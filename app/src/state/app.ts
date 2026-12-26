import { preserveRecovery, restoreAppState, restoreChanged } from "./restore";
import { tabLabel, hasTabName, availableTabName } from "./tabLabel";
import { renamedPath, type RenameChange } from '../../../library/file-explorer-lib/src/lib/directoryChanges';
import { packTabGroups, pruneEmptyGroups, revealActiveTab } from './tabGrouping';
import type { TabGroupColor } from './tabGroupColors';
import { LayoutState, SplitKind } from "../types";
import { defaultLayout, emptyLayout, loadLayout } from "./layout";

export interface Tab {
  id: string;        // 't0', 't1', ...
  name: string;
  groupId?: string;
  layout: LayoutState;
  /** False for freshly-created tabs that haven't chosen a split yet — the UI
   *  shows a PreSplitChooser instead of the grid. Undefined is treated as
   *  true (back-compat with tabs created before this flag existed). */
  splitChosen?: boolean;
  /** True once the user has explicitly renamed this tab. Closing a tab whose
   *  name was never customised won't add it to the recent list — those are
   *  forgettable "탭 N" placeholders, not work the user cared to label.
   *  Undefined defaults to true for back-compat with old persisted tabs. */
  renamed?: boolean;
}

export interface RecentTab {
  name: string;
  layout: LayoutState;
  closedAt: number;  // ms epoch
  groupId?: string;
}

/** `color` is absent in state saved before group colors existed; render it neutrally. */
export interface TabGroup { id: string; name: string; collapsed: boolean; color?: TabGroupColor }

export interface AppPersist {
  version: 1;
  tabs: Tab[];
  activeTabId: string;
  recent: RecentTab[];
  nextTabId: number;
  groups?: TabGroup[];
}

const KEY = "tiles-explorer:app:v1";
const RECENT_MAX = 10;

export function defaultAppState(): AppPersist {
  // First-launch: a configured tab so the user lands directly on the grid.
  const tab: Tab = { id: "t0", name: "탭 1", layout: defaultLayout(), splitChosen: true, renamed: false };
  return { version: 1, tabs: [tab], activeTabId: "t0", recent: [], nextTabId: 1 };
}

/** Migration path: previous schema saved only `LayoutState` under the legacy
 *  key. We promote that into a single-tab AppPersist. `loadLayout()` is
 *  forgiving and falls back to a default layout if nothing is stored. */
function migrateFromLayoutOnly(): AppPersist {
  const layout = loadLayout();
  return {
    version: 1,
    tabs: [{ id: "t0", name: "탭 1", layout, splitChosen: true, renamed: false }],
    activeTabId: "t0",
    recent: [],
    nextTabId: 1,
  };
}

export function loadAppState(): AppPersist {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        const restored = restoreAppState(parsed);
        // Key order differs between saved and restored objects; only real repairs
        // may replace the recovery snapshot (else every launch overwrote it).
        if (restoreChanged(restored, parsed)) preserveRecovery(KEY, raw);
        if (restored) return restored;
      } catch {
        preserveRecovery(KEY, raw);
      }
    }
  } catch {
    // fall through to migration
  }
  return migrateFromLayoutOnly();
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingState: AppPersist | null = null;
export function flushAppState(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (!pendingState) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(pendingState));
    pendingState = null;
  } catch { /* Keep the latest state available for a later save attempt. */ }
}
export function saveAppState(state: AppPersist): void {
  if (saveTimer) clearTimeout(saveTimer);
  pendingState = state;
  saveTimer = setTimeout(flushAppState, 150);
}

// ─── Tab operations ───────────────────────────────────────────────────────

/** Keep parked viewers and recently closed layouts pointed at renamed files. */
export function rebaseAppPaths(state: AppPersist, change: RenameChange): AppPersist {
  const rebase = (layout: LayoutState) => {
    let changed = false;
    const panes = layout.panes.map(pane => {
      if (pane.type !== 'folder' && pane.type !== 'view') return pane;
      const path = renamedPath(pane.path, change);
      if (path === pane.path) return pane;
      changed = true;
      return {...pane, path};
    });
    return changed ? {...layout, panes} : layout;
  };
  let changed = false;
  const tabs = state.tabs.map(tab => {
    const layout = rebase(tab.layout);
    if (layout === tab.layout) return tab;
    changed = true; return {...tab, layout};
  });
  const recent = state.recent.map(tab => {
    const layout = rebase(tab.layout);
    if (layout === tab.layout) return tab;
    changed = true; return {...tab, layout};
  });
  return changed ? {...state, tabs, recent} : state;
}

export function addTab(state: AppPersist): AppPersist {
  const id = `t${state.nextTabId}`;
  let number = state.nextTabId + 1;
  while (hasTabName(state.tabs, `탭 ${number}`)) ++number;
  const tab: Tab = {
    id,
    name: `탭 ${number}`,
    layout: emptyLayout("1x2"),
    splitChosen: false,
    renamed: false,
  };
  return {
    ...state,
    tabs: packTabGroups([...state.tabs, tab]),
    activeTabId: id,
    nextTabId: state.nextTabId + 1,
  };
}

/** Confirm a tab's chosen split — rebuilds the layout with all-empty panes
 *  for that split and flips `splitChosen` true. */
export function confirmTabSplit(state: AppPersist, tabId: string, split: SplitKind): AppPersist {
  return {
    ...state,
    tabs: state.tabs.map((t) =>
      t.id === tabId
        ? {
            ...t,
            splitChosen: true,
            layout: emptyLayout(split, t.layout.nextPaneId),
          }
        : t,
    ),
  };
}

export function closeTab(state: AppPersist, tabId: string): AppPersist {
  if (state.tabs.length <= 1) return state; // last tab is non-closable
  const tab = state.tabs.find((t) => t.id === tabId);
  if (!tab) return state;
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  const remaining = state.tabs.filter((t) => t.id !== tabId);
  const newActive =
    state.activeTabId === tabId
      ? remaining[Math.min(idx, remaining.length - 1)].id
      : state.activeTabId;
  // 닫은 탭은 항상 기억한다. 예전에는 이름을 바꾼 탭만 남겨서, `+` 로 만든
  // (이름 그대로인) 탭은 터미널이 여러 개 돌고 있어도 닫는 즉시 복구 수단이
  // 완전히 사라졌다 — 실수로 닫았을 때 되살릴 방법이 없다는 뜻이라 위험하다.
  // 빈(모든 패널이 empty) 탭만 목록을 어지럽히므로 제외한다.
  const isEmptyTab = tab.layout.panes.every((p) => p.type === "empty");
  const newRecent: RecentTab[] = isEmptyTab
    ? state.recent
    : [
        { name: tabLabel(tab), layout: tab.layout, closedAt: Date.now(), ...(tab.groupId ? {groupId:tab.groupId} : {}) },
        ...state.recent,
      ].slice(0, RECENT_MAX);
  // The new active tab must stay visible and keyboard reachable, and a group
  // left without members must not linger invisibly (it still reserves its name).
  return revealActiveTab(pruneEmptyGroups({ ...state, tabs: remaining, activeTabId: newActive, recent: newRecent }));
}

export function renameTab(state: AppPersist, tabId: string, name: string): AppPersist {
  const trimmed = name.trim() || "탭";
  if (hasTabName(state.tabs, trimmed, tabId)) return state;
  return {
    ...state,
    tabs: state.tabs.map((t) =>
      t.id === tabId ? { ...t, name: trimmed, renamed: true } : t,
    ),
  };
}

export function setActiveTab(state: AppPersist, tabId: string): AppPersist {
  const tab = state.tabs.find((t) => t.id === tabId);
  if (!tab) return state;
  return { ...state, activeTabId: tabId, ...(state.groups ? {groups:state.groups.map(group => group.id === tab.groupId && group.collapsed ? {...group,collapsed:false} : group)} : {}) };
}

/** Run a layout transformation against the currently active tab. */
export function withActiveLayout(
  state: AppPersist,
  fn: (l: LayoutState) => LayoutState,
): AppPersist {
  return {
    ...state,
    tabs: state.tabs.map((t) =>
      t.id === state.activeTabId ? { ...t, layout: fn(t.layout) } : t,
    ),
  };
}

export function restoreRecent(state: AppPersist, closedAt: number): AppPersist {
  const recent = state.recent.find((r) => r.closedAt === closedAt);
  if (!recent) return state;
  const id = `t${state.nextTabId}`;
  // Restored tabs were renamed by definition (that's why they survived to
  // recent), so flag them as already renamed.
  const tab: Tab = {
    id,
    name: availableTabName(state.tabs, recent.name),
    layout: recent.layout,
    splitChosen: true,
    renamed: true,
    ...(state.groups?.some(group => group.id === recent.groupId) ? {groupId:recent.groupId} : {}),
  };
  return {
    ...state,
    tabs: packTabGroups([...state.tabs, tab]),
    activeTabId: id,
    recent: state.recent.filter((r) => r.closedAt !== closedAt),
    nextTabId: state.nextTabId + 1,
    ...(state.groups ? {groups:state.groups.map(group=>group.id === tab.groupId ? {...group,collapsed:false} : group)} : {}),
  };
}
