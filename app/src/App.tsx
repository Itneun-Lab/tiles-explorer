import { openLinkedPane, paneIsBlank, previewSelection, previewLock, cleanPanelLinks } from './state/panelLinks';
import useTabFocus from './components/useTabFocus';
import { focusPane, paneNumber, rememberPaneFocus } from './components/paneFocus';
import useFilePathChanges from './components/useFilePathChanges';
import { moveTab, moveTabToRoot, moveTabGroup, assignTabGroup, addTabGroup, addTabToGroup, renameTabGroup, toggleTabGroup, dissolveTabGroup, setTabGroupColor, shiftTab } from './state/tabGrouping';
import { withParticle } from './state/koreanParticle';
import { decideWindowClose, pauseVideos, runningTerminalCount, windowCloseMessage } from './state/closeGuard';
import { loadTrayOnClose } from './state/uiprefs';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { TabGroupColor } from './state/tabGroupColors';
import type {AppCommand} from './components/CommandPalette';
import CommandPaletteHost, {type CommandPaletteHandle} from './components/CommandPaletteHost';
import { usePopup } from './components/usePopup';
import OperationsCenter from './components/OperationsCenter';
import { EXPLORER_COMMANDS, EXPLORER_COMMAND_EVENT, subscribeRenames, getExplorerPreferences, updateExplorerPreferences } from 'file-explorer-lib';
import { useConfirm } from "./components/useConfirm";
import { tabResources } from "./state/tabResources";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import TabBar from "./components/TabBar";
import TitleBar from "./components/TitleBar";
import UpdateBanner from "./components/UpdateBanner";
import Grid from "./components/Grid";
import CellPicker from "./components/CellPicker";
import PreSplitChooser from "./components/PreSplitChooser";
import SettingsDialog from "./components/SettingsDialog";
import SetupWizard from "./components/SetupWizard";
import { shouldAutoOpen, markSetupDone, restoreSetup, type SetupValues } from "./state/setupWizard";
import {
  updatePanePath,
  setPaneType,
  openCmdInPane,
  clearPane,
  mergeCells,
  unmergePane,
  switchSplit,
} from "./state/layout";
import {
  loadAppState,
  saveAppState,
  flushAppState,
  addTab,
  closeTab,
  renameTab,
  rebaseAppPaths,
  setActiveTab,
  restoreRecent,
  confirmTabSplit,
  type AppPersist,
  type Tab,
  type TabGroup,
} from "./state/app";
import { prewarmNetworkPath } from "file-explorer-lib";
import { createPortal } from "react-dom";
import { loadTheme, saveTheme, Theme } from "./state/theme";
import { loadUiScale, saveUiScale, applyUiScale, loadTabOrientation, saveTabOrientation, loadWorkspaceRailCollapsed, saveWorkspaceRailCollapsed, type TabOrientation } from "./state/uiprefs";
import { LayoutState, SplitKind } from "./types";
import type { CliKind } from "./types";
import { CLI_META } from "cmd-lib/cli";

/** 셀 피커 진행 상태 — 어느 패널에서 열었고 어떤 CLI 백엔드를 골랐는지. */
interface PickerRequest {
  paneId: string;
  cli?: CliKind;
  kind?: 'preview' | 'folder';
  path?: string;
}

// 명령어 도움말 — 앱 전체에서 단일 진입점(타이틀바 버튼)으로만 띄우는 팝업.
// cmd-lib 청크에 있으므로 lazy 로 분리(처음 열 때만 로드).
const CommandHelp = lazy(() => import("./panes/viewers/CommandHelp"));
// Stable reference for the ?? fallback below — a fresh `[]` literal every
// render would defeat TabBar's memo even when groups didn't change.
const EMPTY_TAB_GROUPS: TabGroup[] = [];

// ---------------------------------------------------------------------------
// TabGrid — stable per-tab callbacks so Grid (memo'd) can skip re-renders.
// Only re-renders when its own tab, theme, or stable dispatch fns change.
// ---------------------------------------------------------------------------
interface TabGridProps {
  active: boolean;
  retainViewers: boolean;
  tab: Tab;
  theme: Theme;
  updateTabLayout: (tabId: string, fn: (l: LayoutState) => LayoutState) => void;
  setPickerSource: React.Dispatch<React.SetStateAction<PickerRequest | null>>;
  setTheme: React.Dispatch<React.SetStateAction<Theme>>;
  onConfirmSplit: (tabId: string, split: SplitKind) => void;
}

const TabGrid = memo(function TabGrid({
  active,
  retainViewers,
  tab,
  theme,
  updateTabLayout,
  setPickerSource,
  setTheme,
  onConfirmSplit,
}: TabGridProps) {
  const tabSplitChosen = tab.splitChosen !== false;

  const onPathChange = useCallback(
    (paneId: string, path: string) =>
      updateTabLayout(tab.id, (l) => updatePanePath(l, paneId, path)),
    [tab.id, updateTabLayout],
  );
  const onPickType = useCallback(
    (
      paneId: string,
      t: Parameters<typeof setPaneType>[2],
      cli?: Parameters<typeof setPaneType>[4],
    ) => {
      updateTabLayout(tab.id, (l) => setPaneType(l, paneId, t, "", cli));
    },
    [tab.id, updateTabLayout],
  );
  const onReconfigure = useCallback(
    (paneId: string) => updateTabLayout(tab.id, (l) => clearPane(l, paneId)),
    [tab.id, updateTabLayout],
  );
  const onOpenCmd = useCallback(
    (sourcePaneId: string, cli: CliKind) => setPickerSource({ paneId: sourcePaneId, cli }),
    [setPickerSource],
  );
  const latestSelection = useRef(new Map<string, string | null>());
  const onOpenLinked = useCallback((paneId: string, kind: 'preview' | 'folder', path: string) => {
    setPickerSource({paneId, kind, path});
  }, [setPickerSource]);
  const onPreviewSelection = useCallback((paneId: string, path: string | null) => {
    latestSelection.current.set(paneId, path);
    updateTabLayout(tab.id, layout => previewSelection(layout, paneId, path));
  }, [tab.id, updateTabLayout]);
  const onPreviewLock = useCallback((paneId: string, locked: boolean | null) => {
    updateTabLayout(tab.id, layout => {
      const pane = layout.panes.find(p => p.id === paneId);
      return previewLock(layout, paneId, locked, latestSelection.current.get(pane?.previewSourceId ?? ''));
    });
  }, [tab.id, updateTabLayout]);
  const onMerge = useCallback(
    (paneIds: string[]) => updateTabLayout(tab.id, (l) => mergeCells(l, paneIds)),
    [tab.id, updateTabLayout],
  );
  const onUnmerge = useCallback(
    (paneIds: string[]) =>
      updateTabLayout(tab.id, (l) =>
        paneIds.reduce((acc, id) => unmergePane(acc, id), l),
      ),
    [tab.id, updateTabLayout],
  );
  const onSetPath = useCallback(
    (paneId: string, path: string) =>
      updateTabLayout(tab.id, (l) => updatePanePath(l, paneId, path)),
    [tab.id, updateTabLayout],
  );
  const onPickSplit = useCallback(
    (s: SplitKind) => onConfirmSplit(tab.id, s),
    [tab.id, onConfirmSplit],
  );

  if (!tabSplitChosen) {
    return <PreSplitChooser onPick={onPickSplit} />;
  }

  return (
    <Grid
      active={active}
      retainViewers={retainViewers}
      layout={tab.layout}
      theme={theme}
      onPathChange={onPathChange}
      onPickType={onPickType}
      onReconfigure={onReconfigure}
      onOpenCmd={onOpenCmd}
      onMerge={onMerge}
      onUnmerge={onUnmerge}
      onThemeChange={setTheme}
      onSetPath={onSetPath}
      onOpenLinked={onOpenLinked}
      onPreviewSelection={onPreviewSelection}
      onPreviewLock={onPreviewLock}
    />
  );
});

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------
/** Command search is hidden until it can act on the focused item reliably (code kept). */
const COMMAND_PALETTE_ENABLED = false;

export default function App() {
  const focusedPane = useRef<HTMLElement | null>(null);
  const paletteRef = useRef<CommandPaletteHandle>(null);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (COMMAND_PALETTE_ENABLED && event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'p' && !document.querySelector('dialog[open]')) {
        event.preventDefault(); event.stopPropagation(); openPalette();
      }
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  });
  const [appState, setAppState] = useState<AppPersist>(() => loadAppState());

  // 저장된 레이아웃에 네트워크 경로(UNC)가 있으면 시작 직후 연결을 미리 데운다.
  // NAS 첫 진입이 느린 원인은 우리 열거 로직이 아니라 SMB 세션 설정이었다
  // (계측: 최초 3.6초 → 연결 후 같은 폴더 2ms). 사용자가 클릭할 즈음엔 이미
  // 따뜻하게 만들어 "로딩 중"이 길게 뜨는 것을 없앤다. 실패는 무시한다.
  useEffect(() => {
    const roots = new Set<string>();
    for (const tab of appState.tabs) {
      for (const pane of tab.layout.panes) {
        const p = pane.path;
        if (p && (p.startsWith("\\\\") || p.startsWith("//"))) roots.add(p);
      }
    }
    for (const p of roots) void prewarmNetworkPath(p);
    // 시작 시 1회 — 이후 경로 변경은 실제 진입이 곧 워밍업이다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [theme, setTheme] = useState<Theme>(() => loadTheme());
  const { confirm, confirmation } = useConfirm(theme);
  const [pickerSource, setPickerSource] = useState<PickerRequest | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tabOrientation, setTabOrientation] = useState<TabOrientation>(loadTabOrientation);
  const [railCollapsed, setRailCollapsed] = useState(loadWorkspaceRailCollapsed);
  const toggleRail = useCallback(() => setRailCollapsed(previous => {
    const next = !previous; saveWorkspaceRailCollapsed(next); return next;
  }), []);
  const changeTabOrientation = (orientation: TabOrientation) => {
    setTabOrientation(orientation);
    saveTabOrientation(orientation);
  };
  // 앱 레벨 명령어 도움말 팝업(단일). cmd 패널은 자체 도움말을 숨기고 이걸 쓴다.
  const [helpOpen, setHelpOpen] = useState(false);
  // UI 배율 — uiScale 은 화면에 적용된(미리보기) 값, confirmedScale 은 저장된 값.
  // 둘이 다르면(보류 중) 화면에 적용/되돌리기 플로팅 바를 띄운다.
  const [uiScale, setUiScale] = useState<number>(() => loadUiScale());
  const [confirmedScale, setConfirmedScale] = useState<number>(() => loadUiScale());

  const previewScale = useCallback((scale: number) => {
    setUiScale(scale);
    applyUiScale(scale); // 저장 없이 화면에만 반영(미리보기)
  }, []);
  const confirmScale = useCallback(() => {
    setUiScale((s) => { saveUiScale(s); setConfirmedScale(s); return s; });
  }, []);
  const revertScaleTo100 = useCallback(() => {
    applyUiScale(1);
    saveUiScale(1);
    setUiScale(1);
    setConfirmedScale(1);
  }, []);
  // UI 크기를 확인 바 없이 바로 적용·저장(마법사는 85~125%만 고르게 한다).
  const setScaleNow = useCallback((scale: number) => {
    applyUiScale(scale);
    saveUiScale(scale);
    setUiScale(scale);
    setConfirmedScale(scale);
  }, []);

  // 설정 마법사 — 첫 실행 판단은 작업 공간이 처음 저장되기 전(렌더 중)에 한 번.
  const [setupFirstRun] = useState(() => shouldAutoOpen(localStorage));
  const [setupOpen, setSetupOpen] = useState(false);
  const setupSnapshot = useRef<SetupValues | null>(null);
  // 테마·탭·배율은 App 상태라 렌더 때 값으로 충분하다. 탐색기 설정은 App이 구독하지 않으므로
  // (설정 창에서 바꿔도 App은 다시 그려지지 않는다) 여는 순간에 읽는다.
  const setupCurrent = useRef({ theme, tabOrientation, uiScale: confirmedScale });
  setupCurrent.current = { theme, tabOrientation, uiScale: confirmedScale };
  const openSetupWizard = useCallback(() => {
    if (setupSnapshot.current) return;
    const explorer = getExplorerPreferences();
    const values: SetupValues = { ...setupCurrent.current, navigation: explorer.navigation, density: explorer.density, showHidden: explorer.showHidden, showExtensions: explorer.showExtensions };
    setupSnapshot.current = values;
    previewScale(values.uiScale); // 저장 안 된 배율 미리보기는 버린다
    setSettingsOpen(false);
    setSetupOpen(true);
  }, [previewScale]);
  const finishSetup = () => {
    setupSnapshot.current = null;
    markSetupDone(localStorage);
    setSetupOpen(false);
  };
  const skipSetup = () => {
    const values = setupSnapshot.current;
    if (!values) return; // Esc는 공용 팝업과 dialog cancel 둘 다로 올 수 있다
    setupSnapshot.current = null;
    restoreSetup(values, { setTheme, setTabOrientation: changeTabOrientation, setUiScale: setScaleNow, updateExplorer: updateExplorerPreferences });
    markSetupDone(localStorage);
    setSetupOpen(false);
  };
  useEffect(() => {
    if (!setupFirstRun) return;
    let live = true;
    // 시험 도구는 매번 빈 프로필로 띄우므로 환경 변수로 자동 표시만 끈다(lib.rs).
    const allowed = isTauri() ? invoke<boolean>("setup_wizard_auto_open_allowed").catch(() => true) : Promise.resolve(true);
    void allowed.then((ok) => { if (live && ok) openSetupWizard(); });
    return () => { live = false; };
  }, [setupFirstRun, openSetupWizard]);
  // 탭 활성화 최근순(앞이 가장 최근). LRU 언마운트 대상 선정에 사용.
  const tabRecencyRef = useRef<string[]>([appState.activeTabId]);
  const resources = tabResources(tabRecencyRef.current, appState.tabs, appState.activeTabId);
  const gridHostRef = useRef<HTMLDivElement>(null);
  const rememberTabFocus = useTabFocus(gridHostRef, appState.activeTabId);

  useEffect(() => { saveAppState(appState); }, [appState]);
  // Window close (titlebar ✕, Alt+F4, taskbar) hides the window in the tray when that setting is on, so
  // terminals keep running. Otherwise it ends every running terminal, so it gets the same confirmation as
  // closing a tab. With a close-requested listener Tauri prevents the close and the API destroys the window
  // after this handler unless it calls preventDefault — so any failure must fall through to closing.
  const closeGuard = useRef({ tabs: appState.tabs, mounted: resources.mounted, confirm });
  closeGuard.current = { tabs: appState.tabs, mounted: resources.mounted, confirm };
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWindow().onCloseRequested(async (event) => {
      const { tabs, mounted, confirm: ask } = closeGuard.current;
      const outcome = await decideWindowClose({
        hideToTray: () => invoke<boolean>('hide_to_tray', { enabled: loadTrayOnClose() }),
        // update:local, the installer and Windows shutdown end a hidden app without this close path.
        afterHide: () => { flushAppState(); pauseVideos(); },
        message: () => windowCloseMessage(tabs, mounted),
        ask,
      });
      if (outcome !== 'closing') { event.preventDefault(); return; }
      flushAppState();
    }).then(stop => { if (disposed) stop(); else unlisten = stop; }, () => {});
    return () => { disposed = true; unlisten?.(); };
  }, []);
  useEffect(() => {
    window.addEventListener('pagehide', flushAppState);
    window.addEventListener('beforeunload', flushAppState);
    return () => {
      window.removeEventListener('pagehide', flushAppState);
      window.removeEventListener('beforeunload', flushAppState);
      flushAppState();
    };
  }, []);
  useEffect(() => subscribeRenames(change => {
    setAppState(previous => rebaseAppPaths(previous, change));
  }), []);
  useFilePathChanges();
  useEffect(() => { saveTheme(theme); }, [theme]);
  // 저장된 UI 글꼴/배율을 마운트 시 1회 적용(재시작 후에도 유지).
  useEffect(() => { applyUiScale(uiScale); }, []);

  // 탭 전환 단축키: Ctrl+Tab(다음)·Ctrl+Shift+Tab(이전)·Alt+Shift+←/→.
  // setAppState 함수형 업데이트로 항상 최신 탭 목록을 읽어 순환 이동한다.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('dialog[open]')) return;
      let dir = 0;
      if (e.key === "Tab" && e.ctrlKey) dir = e.shiftKey ? -1 : 1;
      else if (e.altKey && e.shiftKey && e.key === "ArrowRight") dir = 1;
      else if (e.altKey && e.shiftKey && e.key === "ArrowLeft") dir = -1;
      else return;
      e.preventDefault();
      setAppState((prev) => {
        if (prev.tabs.length < 2) return prev;
        const idx = prev.tabs.findIndex((t) => t.id === prev.activeTabId);
        if (idx < 0) return prev;
        const nextIdx = (idx + dir + prev.tabs.length) % prev.tabs.length;
        return setActiveTab(prev, prev.tabs[nextIdx].id);
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Alt+1…9: focus the active tab's pane with that number, counted left to right, then down. Capture phase, so a
  // terminal or viewer that has the focus never sees the key. A number with no pane is left alone.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const number = paneNumber(e);
      if (!number || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
      const tab = gridHostRef.current?.querySelector<HTMLElement>('.tab-content[data-active="true"]');
      if (!tab || !focusPane(tab, number, document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // F6 while the focus is outside every pane (a tab was just clicked, or nothing has it): the address bar of
  // this tab's explorer — the one used last, else the first. Inside an explorer pane the pane handles the key
  // itself; terminals, viewers, menus and text inputs keep it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F6" || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (!target || document.querySelector('dialog[open]')) return;
      if (target !== document.body && !target.closest('.tab-bar, .tab-rail, .titlebar')) return;
      if (target.matches('input, textarea, select') || target.closest('[role="menu"]')) return;
      const tab = gridHostRef.current?.querySelector<HTMLElement>('.tab-content[data-active="true"]');
      const pane = focusedPane.current;
      const root = (pane && tab?.contains(pane) ? pane.querySelector<HTMLElement>('.fe-root') : null)
        ?? tab?.querySelector<HTMLElement>('.fe-root');
      if (!root) return;
      e.preventDefault();
      root.dispatchEvent(new CustomEvent(EXPLORER_COMMAND_EVENT, { detail: 'path' }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 명령어 도움말 — 앱 레벨 단일 토글(F1, Ctrl+/). 입력 중에는 가로채지 않는다.
  // Esc·바깥 클릭(타이틀바 도움말 버튼은 토글이라 제외)·창 blur 닫기와 포커스 복원은 usePopup 이 맡는다.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const editing = tag === "INPUT" || tag === "TEXTAREA";
      if (e.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (e.key === "F1" || (e.key === "/" && (e.ctrlKey || e.metaKey) && !editing)) {
        e.preventDefault();
        setHelpOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const helpRef = useRef<HTMLDivElement>(null);
  usePopup({ open: helpOpen, onClose: () => setHelpOpen(false), ref: helpRef, outside: true, blur: true, ignore: ".win-btn.help" });

  // 활성 탭 전환 시 셀 피커는 닫는다(폴더 탐색 등 레이아웃 변경에는 반응하지 않도록 분리).
  useEffect(() => { setPickerSource(null); }, [appState.activeTabId]);

  // Commit visit order after render. Only previously visited terminal tabs stay
  // mounted beyond the viewer-cache capacity; unopened terminals do not start.
  useEffect(() => { tabRecencyRef.current = resources.visits; });

  const updateTabLayout = useCallback((tabId: string, fn: (l: LayoutState) => LayoutState) => {
    setAppState(prev => {
      let changed = false;
      const tabs = prev.tabs.map(tab => {
        if (tab.id !== tabId) return tab;
        const layout = fn(tab.layout);
        if (layout === tab.layout) return tab;
        changed = true;
        return {...tab, layout:{...layout, panes:cleanPanelLinks(layout.panes)}};
      });
      return changed ? {...prev,tabs} : prev;
    });
  }, []);

  const onConfirmSplit = useCallback((tabId: string, split: SplitKind) => {
    setAppState((prev) => confirmTabSplit(prev, tabId, split));
  }, []);

  const activeTab = useMemo(
    () => appState.tabs.find((t) => t.id === appState.activeTabId),
    [appState.tabs, appState.activeTabId],
  );

  const onSelectTab = useCallback((id: string) => setAppState((prev) => setActiveTab(prev, id)), []);
  const onAddTab = useCallback(() => setAppState((prev) => addTab(prev)), []);
  const onAddTabGroup = useCallback(() => setAppState((prev) => addTabGroup(prev)), []);
  const onAddTabToGroup = useCallback((groupId: string) => setAppState((prev) => addTabToGroup(prev, groupId)), []);
  /** 탭 격자 분할 변경 — switchSplit 은 격자를 새로 만들므로 열려 있던 패널
   *  내용(폴더/뷰어/터미널)이 전부 사라진다. 되돌릴 수 없으니 확인받는다. */
  const onChangeSplit = useCallback(async (tabId: string, split: SplitKind) => {
    const tab = appState.tabs.find((t) => t.id === tabId);
    // Same split: nothing changes, so don't ask and don't rebuild (that wiped every pane).
    if (!tab || tab.splitChosen !== false && tab.layout.split === split) return;
    const used = tab?.layout.panes.filter((p) => p.type !== "empty").length ?? 0;
    if (used > 0) {
      const ok = await confirm(
        `분할을 ${split} 로 바꾸면 이 탭에 열려 있는 패널 ${used}개가 모두 닫힙니다. 계속할까요?`,
      );
      if (!ok) return;
    }
    updateTabLayout(tabId, (l) => switchSplit(l, split));
  }, [appState.tabs, confirm, updateTabLayout]);

  const onCloseTab = useCallback(async (id: string) => {
    // 탭을 닫으면 그 안의 모든 터미널이 함께 종료된다(각 Terminal 언마운트 →
    // pty_kill). 진행 중인 AI CLI 세션이 통째로 날아갈 수 있으므로, 터미널이
    // 하나라도 있으면 확인을 받는다 — 패널 닫기(CmdPane)와 같은 기준.
    const tab = appState.tabs.find((t) => t.id === id);
    const cmdCount = tab?.layout.panes.filter((p) => p.type === "cmd").length ?? 0;
    if (cmdCount > 0) {
      const ok = await confirm(
        `이 탭에 터미널 ${cmdCount}개가 열려 있습니다. 닫으면 모두 종료됩니다. 닫을까요?`,
      );
      if (!ok) return;
    }
    setAppState((prev) => closeTab(prev, id));
  }, [appState.tabs, confirm]);
  const onRenameTab = useCallback((id: string, name: string) =>
    setAppState((prev) => renameTab(prev, id, name)), []);
  const onRestoreRecent = useCallback((closedAt: number) =>
    setAppState((prev) => restoreRecent(prev, closedAt)), []);
  const onMoveTab = useCallback((id: string, target: string, after: boolean) =>
    setAppState(previous => moveTab(previous, id, target, after)), []);
  const onMoveTabToRoot = useCallback((id: string, target?: string, after?: boolean) =>
    setAppState(previous => moveTabToRoot(previous, id, target, after)), []);
  const onShiftTab = useCallback((id: string, delta: -1 | 1) =>
    setAppState(previous => shiftTab(previous, id, delta)), []);
  const onMoveTabGroup = useCallback((id: string, target?: string, after?: boolean) =>
    setAppState(previous => moveTabGroup(previous, id, target, after)), []);
  const onAssignTabGroup = useCallback((id: string, group?: string) =>
    setAppState(previous => assignTabGroup(previous, id, group)), []);
  const onRenameTabGroup = useCallback((id: string, name: string) =>
    setAppState(previous => renameTabGroup(previous, id, name)), []);
  const onToggleTabGroup = useCallback((id: string) =>
    setAppState(previous => toggleTabGroup(previous, id)), []);
  const onDissolveTabGroup = useCallback((id: string) =>
    setAppState(previous => dissolveTabGroup(previous, id)), []);
  const onSetTabGroupColor = useCallback((id: string, color: TabGroupColor) =>
    setAppState(previous => setTabGroupColor(previous, id, color)), []);
  const onToggleSettings = useCallback(() => setSettingsOpen((v) => !v), []);

  const onPickerPick = async (targetPaneId: string) => {
    if (!pickerSource || !activeTab) return;
    const { paneId, kind, path } = pickerSource;
    const cli = pickerSource.cli ?? 'cmd';
    const label = kind === 'preview' ? '선택 파일 미리보기' : kind === 'folder' ? '폴더' : `${CLI_META[cli].label} 터미널`;
    const source = activeTab.layout.panes.find((p) => p.id === paneId);
    const target = activeTab.layout.panes.find((p) => p.id === targetPaneId);
    const srcTabId = activeTab.id;
    if (!source || !target) {
      setPickerSource(null);
      return;
    }
    // 점유된 셀이면 닫고 열지 확인 — 취소하면 피커를 열어둔 채 다른 셀을 고를 수 있다.
    // 파일이 열려 있지 않은 뷰어는 잃을 것이 없으므로 빈 셀처럼 바로 연다.
    if (!paneIsBlank(target)) {
      const what =
        target.type === "folder" ? `폴더 패널(${target.path || "빈 경로"})`
        : target.type === "cmd" ? `${CLI_META[target.cli ?? "cmd"].label} 터미널`
        : `뷰어(${target.path || "빈 경로"})`;
      const ok = await confirm(
        `선택한 자리에 ${withParticle(what, "이/가")} 열려 있습니다.\n닫고 ${withParticle(label, "을/를")} 열까요?`,
      );
      if (!ok) return;
    }
    setPickerSource(null);
    updateTabLayout(srcTabId, l => kind ? openLinkedPane(l, targetPaneId, paneId, kind, path ?? '') : openCmdInPane(l, targetPaneId, source.path, cli));
  };

  function openPalette() {
    if (document.querySelector('dialog[open]')) return;
    const visible = gridHostRef.current?.querySelector<HTMLElement>('.tab-content:not([style*="none"])');
    const pane = focusedPane.current && visible?.contains(focusedPane.current) ? focusedPane.current : visible?.querySelector<HTMLElement>('.pane-cell');
    const root = pane?.querySelector<HTMLElement>('.fe-root');
    const commands: AppCommand[] = [
      {id:'settings',label:'설정 열기',run:() => setSettingsOpen(true)},
      {id:'new-tab',label:'새 탭',run:onAddTab},
    ];
    if (root) for (const command of EXPLORER_COMMANDS) {
      if ((command.id === 'back' && root.dataset.canBack !== 'true') || (command.id === 'forward' && root.dataset.canForward !== 'true') || (command.id === 'up' && root.dataset.canUp !== 'true')) continue;
      if (['copy','cut','rename','delete'].includes(command.id) && root.dataset.hasSelection !== 'true') continue;
      if (command.id === 'paste' && root.dataset.hasClipboard !== 'true') continue;
      if (['new-folder','open-folder'].includes(command.id) && !root.dataset.currentPath) continue;
      commands.push({...command,run:() => { if (root.isConnected && visible?.contains(root)) root.dispatchEvent(new CustomEvent(EXPLORER_COMMAND_EVENT,{detail:command.id})); }});
    }
    const media = pane?.querySelector('.mixed-media');
    if (media) for (const [id,label,title] of [['previous','이전 파일','이전 파일 (Page Up)'],['next','다음 파일','다음 파일 (Page Down)'],['grid','미디어 목록 보기','그리드 보기']] as const) {
      const button = media.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
      if (button && !button.disabled) commands.push({id,label,shortcut:id === 'next' ? 'Page Down' : id === 'previous' ? 'Page Up' : undefined,run:() => {if (button.isConnected) button.click();}});
    }
    paletteRef.current?.open(commands);
  }

  if (!activeTab) {
    return <div className="app-shell" data-theme={theme}>no tab</div>;
  }

  // Global drag fallback so the OS never paints the "not allowed" (X) cursor
  // over parts of the app that take no drops. preventDefault on dragenter + dragover both
  // accept the drag at the window level; dropEffect = "copy" makes the cursor
  // show the + glyph everywhere. ViewPane's own handlers also set "copy" and
  // do the real path handoff; outside a ViewPane, the bubble reaches this
  // shell handler which silently swallows the drop.
  // A tab being reordered can only land in the tab bar (whose targets stop the
  // bubble); everywhere else show "none" instead of a "+" that does nothing.
  // A target inside the app that already accepted the drag (preventDefault) has
  // chosen its own effect: an explorer says "none" for a drag inside the folder
  // the items already live in, "move" within a drive. Never overwrite it here.
  const shellDropEffect = (e: React.DragEvent) =>
    Array.from(e.dataTransfer.types).includes("application/x-tiles-tab") ? "none" : "copy";
  const onShellDragEnter = (e: React.DragEvent) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = shellDropEffect(e);
  };
  const onShellDragOver = (e: React.DragEvent) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = shellDropEffect(e);
  };
  const onShellDrop = (e: React.DragEvent) => {
    e.preventDefault();
  };

  return (
    <div
      className="app-shell"
      data-theme={theme}
      onFocusCapture={event => { const target = event.target as HTMLElement; rememberTabFocus(target); rememberPaneFocus(target); const pane = target.closest<HTMLElement>('.pane-cell'); if (pane) focusedPane.current = pane; }}
      onMouseDownCapture={event => { const pane = (event.target as HTMLElement).closest<HTMLElement>('.pane-cell'); if (pane) focusedPane.current = pane; }}
      onDragEnter={onShellDragEnter}
      onDragOver={onShellDragOver}
      onDrop={onShellDrop}
    >
      <TitleBar onToggleHelp={() => setHelpOpen((v) => !v)} helpActive={helpOpen} onOpenPalette={COMMAND_PALETTE_ENABLED ? openPalette : undefined} actions={<OperationsCenter theme={theme} />} onToggleSettings={onToggleSettings} settingsActive={settingsOpen} />
      <UpdateBanner theme={theme} runningTerminals={runningTerminalCount(appState.tabs, resources.mounted)} />
      <div className={`app-workspace tabs-${tabOrientation}`}>
      <TabBar
        collapsed={railCollapsed}
        onToggleCollapsed={toggleRail}
        orientation={tabOrientation}
        tabs={appState.tabs}
        groups={appState.groups ?? EMPTY_TAB_GROUPS}
        onMove={onMoveTab}
        onMoveRoot={onMoveTabToRoot}
        onMoveGroup={onMoveTabGroup}
        onAssignGroup={onAssignTabGroup}
        onRenameGroup={onRenameTabGroup}
        onToggleGroup={onToggleTabGroup}
        onDissolveGroup={onDissolveTabGroup}
        onSetGroupColor={onSetTabGroupColor}
        onShiftTab={onShiftTab}
        activeTabId={appState.activeTabId}
        recent={appState.recent}
        onSelect={onSelectTab}
        onAdd={onAddTab}
        onAddGroup={onAddTabGroup}
        onAddToGroup={onAddTabToGroup}
        onClose={onCloseTab}
        onChangeSplit={onChangeSplit}
        onRename={onRenameTab}
        onRestoreRecent={onRestoreRecent}
      />
      <div className="app-body">
        <div className="grid-host" ref={gridHostRef}>
          {appState.tabs
            .filter((t) => resources.mounted.has(t.id))
            .map((tab) => {
              const visible = tab.id === appState.activeTabId;
              return (
                <div
                  key={tab.id}
                  className="tab-content"
                  data-active={visible}
                  style={{ display: visible ? "flex" : "none" }}
                >
                  <TabGrid
                    active={visible}
                    retainViewers={resources.retainedViewers.has(tab.id)}
                    tab={tab}
                    theme={theme}
                    updateTabLayout={updateTabLayout}
                    setPickerSource={setPickerSource}
                    setTheme={setTheme}
                    onConfirmSplit={onConfirmSplit}
                  />
                </div>
              );
            })}
          {pickerSource && (
            <CellPicker
              layout={activeTab.layout}
              sourcePaneId={pickerSource.paneId}
              cliLabel={pickerSource.kind === 'preview' ? '미리보기' : pickerSource.kind === 'folder' ? '폴더' : CLI_META[pickerSource.cli ?? 'cmd'].label}
              onPick={onPickerPick}
              onCancel={() => setPickerSource(null)}
            />
          )}
        </div>
        <SettingsDialog
          confirmedScale={confirmedScale}
          onConfirmScale={confirmScale}
          onRevertScale={revertScaleTo100}
          tabOrientation={tabOrientation}
          onTabOrientationChange={changeTabOrientation}
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          theme={theme}
          onThemeChange={setTheme}
          uiScale={uiScale}
          onPreviewScale={previewScale}
          onOpenSetupWizard={openSetupWizard}
        />
        {setupOpen && (
          <SetupWizard
            theme={theme}
            onThemeChange={setTheme}
            tabOrientation={tabOrientation}
            onTabOrientationChange={changeTabOrientation}
            uiScale={uiScale}
            onScaleChange={setScaleNow}
            hasExplorer={activeTab.layout.panes.some((pane) => pane.type === "folder")}
            onFinish={finishSetup}
            onSkip={skipSetup}
          />
        )}
      </div>

      </div>

      {uiScale !== confirmedScale && !settingsOpen &&
        createPortal(
          <div className="scale-revert-bar" data-theme={theme} role="dialog" aria-label="UI 배율 확인">
            <span className="scale-revert-msg">
              UI 배율 <b>{Math.round(uiScale * 100)}%</b> — 유지할까요?
            </span>
            <button className="scale-revert-undo" onClick={revertScaleTo100} title="100%로 되돌리기">
              100%로 되돌리기
            </button>
            <button className="scale-revert-keep" onClick={confirmScale}>적용</button>
          </div>,
          document.body,
        )}

      {helpOpen && (
        <div className="help-popup" role="dialog" aria-label="명령어 도움말" ref={helpRef}>
          <div className="help-popup-bar">
            <span className="help-popup-title">📖 명령어 도움말</span>
            <span className="help-popup-hint">F1 · Ctrl+/</span>
            <button className="help-popup-close" title="닫기 (Esc)" onClick={() => setHelpOpen(false)}>×</button>
          </div>
          <div className="help-popup-body">
            <Suspense fallback={<div className="view-text-loading">로딩 중…</div>}>
              <CommandHelp autoFocus />
            </Suspense>
          </div>
        </div>
      )}
      {confirmation}
      <CommandPaletteHost ref={paletteRef} theme={theme} />
    </div>
  );
}
