import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RecentTab, Tab, TabGroup } from "../state/app";
import { tabLabel, hasTabName, normalizedTabName } from "../state/tabLabel";
import { SPLIT_KINDS, type SplitKind } from "../types";
import { fixedCoord, type TabOrientation } from "../state/uiprefs";
import { TAB_GROUP_COLORS, TAB_GROUP_COLOR_LABELS, type TabGroupColor } from "../state/tabGroupColors";
import { rootItemKeys } from "../state/tabOrder";
import { clickOrigin, focusOptions, restoreFocusToActivePane, type InputOrigin } from "./popupCore";
import { usePopup } from "./usePopup";

interface Props {
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  orientation: TabOrientation;
  tabs: Tab[];
  activeTabId: string;
  recent: RecentTab[];
  onSelect: (tabId: string) => void;
  onAdd: () => void;
  /** New tab inside a new group ("새 그룹"). */
  onAddGroup?: () => void;
  /** New tab at the end of an existing group ("새 탭" on the group's menu). */
  onAddToGroup?: (groupId: string) => void;
  onClose: (tabId: string) => void;
  onRename: (tabId: string, name: string) => void;
  onRestoreRecent: (closedAt: number) => void;
  /** 탭의 격자 분할 변경. 열려 있는 패널 내용은 사라지므로 호출부에서 확인받는다. */
  onChangeSplit: (tabId: string, split: SplitKind) => void;
  groups: TabGroup[];
  onMove: (tabId: string, targetId: string, after: boolean) => void;
  onMoveRoot: (tabId: string, targetId?: string, after?: boolean) => void;
  onMoveGroup: (groupId: string, targetId?: string, after?: boolean) => void;
  onAssignGroup: (tabId: string, groupId?: string) => void;
  onRenameGroup: (id: string, name: string) => void;
  onToggleGroup: (id: string) => void;
  onDissolveGroup: (id: string) => void;
  onSetGroupColor: (id: string, color: TabGroupColor) => void;
  /** One-step reorder (Ctrl+Shift+PageUp/PageDown on a focused tab). */
  onShiftTab?: (tabId: string, delta: -1 | 1) => void;
}

interface TabItemProps {
  tab: Tab;
  tabs: Tab[];
  active: boolean;
  /** Owns the strip's single Tab stop (the active tab, or the first visible one when a
   *  collapsed group hides the active tab). */
  focusable: boolean;
  closable: boolean;
  editing: boolean;
  onSelect: () => void;
  onClose: () => void;
  onStartRename: () => void;
  onCommitRename: (name: string) => void;
  onCancelRename: () => void;
  /** Blur with an invalid name: revert and leave edit mode instead of trapping focus. */
  onRejectRename: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  drag: React.HTMLAttributes<HTMLDivElement>;
}

function TabItem({
  tab,
  tabs,
  active,
  focusable,
  closable,
  editing,
  onSelect,
  onClose,
  onCommitRename,
  onCancelRename,
  onRejectRename,
  onContextMenu,
  drag,
}: TabItemProps) {
  const label = tabLabel(tab);
  const [draft, setDraft] = useState(label);
  const duplicate = hasTabName(tabs, draft.trim() || '탭', tab.id);
  const inputRef = useRef<HTMLInputElement>(null);
  // Enter/Escape already decided the edit; the blur from unmounting must not decide again.
  const settled = useRef(false);

  useEffect(() => {
    if (editing) {
      settled.current = false;
      setDraft(label);
      // Defer focus to next tick so React commits the input first.
      const t = setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
      return () => clearTimeout(t);
    }
    // Only (re)seed the draft when entering edit mode. `label` for an
    // un-renamed tab tracks its folder pane's live path (see tabLabel()) —
    // depending on it here would wipe whatever the user is mid-typing if a
    // background path rebase (e.g. a directory rename event) relabels this
    // tab while the rename input is still open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  return (
    <div
      {...drag}
      className={`tab-item ${active ? "active" : ""}`}
      onMouseDown={(e) => {
        if (e.button === 0 && !editing) onSelect();
      }}
      onAuxClick={(e) => {
        if (e.button === 1 && closable) {
          e.preventDefault();
          onClose();
        }
      }}
      onContextMenu={onContextMenu}
      role="tab"
      aria-label={label}
      aria-selected={active}
      tabIndex={active || focusable ? 0 : -1}
      onKeyDown={(e) => { if (!editing && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onSelect(); } }}
      title={editing ? "" : `${label} · 우클릭으로 이름 변경/닫기 · F2 이름 변경`}
      aria-keyshortcuts="F2"
    >
      <svg className="tab-file-icon" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M5 2h6l4 4v12H5Z"/><path d="M11 2v5h4"/></svg>
      {editing ? (
        <span className="tab-name-editor"><input
          ref={inputRef}
          className="tab-name-input"
          value={draft}
          aria-label="탭 이름"
          aria-invalid={duplicate}
          aria-describedby={duplicate ? `tab-name-error-${tab.id}` : undefined}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (settled.current) return;
            settled.current = true;
            if (duplicate) onRejectRename(); else onCommitRename(draft);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !(e.nativeEvent as { isComposing?: boolean }).isComposing) { e.preventDefault(); if (!duplicate) { settled.current = true; onCommitRename(draft); } }
            else if (e.key === "Escape") { settled.current = true; onCancelRename(); }
            e.stopPropagation();
          }}
          onClick={(e) => e.stopPropagation()}
        />{duplicate && <span className="tab-name-error" id={`tab-name-error-${tab.id}`} role="alert">이미 사용 중인 탭 이름입니다.</span>}</span>
      ) : (
        <span className="tab-name">{label}</span>
      )}
      {closable && !editing && (
        <button
          className="tab-close"
          title="탭 닫기"
          // The tab selects on mousedown. Without this, closing a background tab first switched to it
          // (starting its terminals and folder loads), and cancelling the confirmation left you there.
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
        >
          ✕
        </button>
      )}
    </div>
  );
}

interface ContextMenuState {
  /** Tab menu target. Group menus leave it empty and set `groupId`. */
  tabId: string;
  /** "add": the 새 탭 / 새 그룹 chooser (+ button or right-click on empty rail space). */
  kind?: 'add';
  groupId?: string;
  x: number;
  y: number;
}

// App re-renders for many reasons unrelated to tabs (theme, settings, picker,
// preview links). Memoize so TabBar only re-renders when its own props
// change — callers must pass stable (useCallback'd) handlers and arrays.
const TabBar = memo(function TabBar({
  collapsed = false,
  onToggleCollapsed,
  orientation,
  tabs,
  activeTabId,
  recent,
  onSelect,
  onAdd,
  onAddGroup,
  onAddToGroup,
  onClose,
  onRename,
  onRestoreRecent,
  onChangeSplit,
  groups,
  onMove,
  onMoveRoot,
  onMoveGroup,
  onAssignGroup,
  onRenameGroup,
  onToggleGroup,
  onDissolveGroup,
  onSetGroupColor,
  onShiftTab,
}: Props) {
  const [recentOpen, setRecentOpen] = useState(false);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const recentRef = useRef<HTMLDivElement>(null);
  const colorRef = useRef<HTMLDivElement>(null);
  // Menus close on Esc (topmost only, never reaching the panes), outside click and window blur,
  // and hand focus back to whatever opened them.
  const menuPopup = usePopup({ open: !!menu, onClose: () => setMenu(null), ref: menuRef, outside: true, blur: true });
  const recentPopup = usePopup({ open: recentOpen, onClose: () => setRecentOpen(false), ref: recentRef, outside: true, blur: true, ignore: '.recent-btn', focus: '.recent-item' });
  useLayoutEffect(() => {
    const node=menuRef.current;
    if (!menu || !node) return;
    const rect=node.getBoundingClientRect();
    node.style.left=`${fixedCoord(Math.max(8,Math.min(menu.x,window.innerWidth-rect.width-8)))}px`;
    node.style.top=`${fixedCoord(Math.max(8,Math.min(menu.y,window.innerHeight-rect.height-8)))}px`;
    // A right-click opens it without the keyboard outline on the first item; Shift+F10 / the menu key keeps it.
    if (!node.contains(document.activeElement)) node.querySelector<HTMLElement>('button:not(:disabled)')?.focus(focusOptions());
  },[menu,groups.length]);
  const dragged = useRef<{kind:'tab'|'group';id:string} | null>(null);
  const [drop, setDrop] = useState<{id:string;after:boolean} | null>(null);
  /** dragover fires continuously; keep the same state object while the slot is unchanged
   *  so React skips the re-render instead of rebuilding the bar on every event. */
  const showDrop = (next: {id:string;after:boolean} | null) =>
    setDrop(previous => previous === next || previous && next && previous.id === next.id && previous.after === next.after ? previous : next);
  // Something created from the add menu opens its name for editing once it shows up in props.
  const pendingRename = useRef<{kind:'tab'|'group';tabs:Set<string>;groups:Set<string>;at:number;origin:InputOrigin} | null>(null);
  /** How the open rename was started: a keyboard one (F2, the menu key) gives focus back to its tab or group,
   *  a mouse one to the pane, without the keyboard outline even when the name was confirmed with Enter. */
  const renameOrigin = useRef<InputOrigin>('mouse');
  const [groupEdit, setGroupEdit] = useState<{id:string;name:string} | null>(null);
  /** Shown after Enter on an invalid group name (kept in edit mode). */
  const [groupEditError, setGroupEditError] = useState<string | null>(null);
  const groupEditSettled = useRef(false);
  const [colorEdit, setColorEdit] = useState<string | null>(null);
  // Collapsed vertical rail = a thin edge strip. Hovering it (or dragging over it, or
  // focusing its handle) slides the full tab list over the workspace without moving panes.
  const docked = orientation === 'vertical' && collapsed;
  const [peek, setPeek] = useState(false);
  const peekTimer = useRef<number | undefined>(undefined);
  const hovered = useRef(false);
  const schedulePeek = (open: boolean, delay: number) => {
    window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => setPeek(open), delay);
  };
  useEffect(() => () => window.clearTimeout(peekTimer.current), []);
  useEffect(() => { if (!docked) { window.clearTimeout(peekTimer.current); setPeek(false); } }, [docked]);
  // Right after "탭 접기" the pointer is still where the list was: don't pop it back open until
  // the pointer actually reaches the edge strip (or leaves and comes back).
  const hoverArmed = useRef(true);
  useLayoutEffect(() => { if (docked) hoverArmed.current = false; }, [docked]);
  const colorPopup = usePopup({ open: colorEdit !== null, onClose: () => setColorEdit(null), ref: colorRef });
  /** Brief status line, e.g. when a blur discarded a duplicate name. */
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = (message: string) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = setTimeout(() => { noticeTimer.current = null; setNotice(null); }, 3500);
  };
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);
  const visibleTabs = tabs.filter(tab => !groups.find(group => group.id === tab.groupId)?.collapsed);
  const groupNameTaken = (name: string, exceptId?: string) => groups.some(group => group.id !== exceptId && normalizedTabName(group.name) === normalizedTabName(name));
  const endDrag = () => { dragged.current = null; showDrop(null); };
  // A horizontal strip overflows sideways; map the ordinary vertical wheel onto it.
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || orientation !== 'horizontal') return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || strip.scrollWidth <= strip.clientWidth) return;
      e.preventDefault();
      strip.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? strip.clientWidth : 1);
    };
    strip.addEventListener('wheel', onWheel, { passive: false });
    return () => strip.removeEventListener('wheel', onWheel);
  }, [orientation]);
  useEffect(() => {
    barRef.current?.querySelector('.tab-item.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId, orientation]);

  const closable = tabs.length > 1;

  /** Arrow/Home/End move between the menu's buttons; typing in its name field is left alone. */
  function menuKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    menuPopup.onKeyDown(e);
    if (e.nativeEvent.isComposing || (e.target as HTMLElement).tagName === 'INPUT') return;
    if (e.key === 'Tab') { setMenu(null); return; }
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)'));
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? (at + 1) % items.length : e.key === 'ArrowUp' ? (at <= 0 ? items.length - 1 : at - 1)
      : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
    if (next < 0 || !items.length) return;
    e.preventDefault();
    items[next]?.focus({ preventScroll: true });
  }

  function openContextMenu(tabId: string, e: React.MouseEvent, groupId?: string) {
    e.preventDefault();
    e.stopPropagation();
    // Keyboard (Shift+F10 / menu key) opens at 0,0; anchor to the focused control instead.
    const anchor = e.clientX === 0 && e.clientY === 0 ? (e.currentTarget as HTMLElement | null)?.getBoundingClientRect?.() : undefined;
    setMenu({ tabId, ...(groupId ? {groupId} : {}), x: anchor ? anchor.left : e.clientX, y: anchor ? anchor.bottom : e.clientY });
  }
  function openAddMenu(e: React.MouseEvent, anchor?: DOMRect) {
    e.preventDefault();
    e.stopPropagation();
    setMenu(current => current?.kind === 'add' && anchor ? null : { tabId: '', kind: 'add', x: anchor ? anchor.left : e.clientX, y: anchor ? anchor.bottom + 4 : e.clientY });
  }
  function createAndRename(kind: 'tab' | 'group', origin: InputOrigin, groupId?: string) {
    pendingRename.current = { kind, tabs: new Set(tabs.map(tab => tab.id)), groups: new Set(groups.map(group => group.id)), at: Date.now(), origin };
    setMenu(null);
    if (groupId) onAddToGroup?.(groupId); else if (kind === 'tab') onAdd(); else onAddGroup?.();
  }

  /** Collapsed rail: an editor only works while the overlay list is visible. */
  function holdPeekOpen() {
    if (!docked) return;
    window.clearTimeout(peekTimer.current);
    setPeek(true);
  }
  function startRename(tabId: string, origin: InputOrigin) {
    holdPeekOpen();
    renameOrigin.current = origin;
    setEditingTabId(tabId);
    setMenu(null);
  }
  /** Once the name field is gone (focus fell to <body>): back to the tab or group header after a keyboard
   *  rename, otherwise to the active pane (see renameOrigin). */
  function returnFocusAfterRename(selector: string) {
    if (renameOrigin.current !== 'keyboard') { restoreFocusToActivePane('mouse'); return; }
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const target = barRef.current?.querySelector<HTMLElement>(selector);
      if (target) target.focus({ preventScroll: true }); else restoreFocusToActivePane('keyboard');
    });
  }
  const tabSelector = (tabId: string) => `.tab-item[data-tab-id="${tabId}"]`;
  const groupSelector = (groupId: string) => `.tab-group-header[data-group-id="${groupId}"] .tab-group-toggle`;

  function commitRename(tabId: string, name: string) {
    // Confirming the name unchanged (e.g. a just-created "탭 3") is not a rename: an unnamed tab
    // keeps following its folder's name instead of being pinned to the placeholder.
    const current = tabs.find(tab => tab.id === tabId);
    if (current && name.trim() === tabLabel(current)) { setEditingTabId(null); returnFocusAfterRename(tabSelector(tabId)); return; }
    if (hasTabName(tabs, name.trim() || '탭', tabId)) return;
    onRename(tabId, name);
    setEditingTabId(null);
    returnFocusAfterRename(tabSelector(tabId));
  }

  function startGroupRename(id: string, name: string, origin: InputOrigin) {
    holdPeekOpen();
    renameOrigin.current = origin;
    groupEditSettled.current = false;
    setGroupEditError(null);
    setGroupEdit({id, name});
    setMenu(null);
  }
  useEffect(() => {
    const pending = pendingRename.current;
    if (!pending) return;
    if (pending.kind === 'tab') {
      const created = tabs.find(tab => !pending.tabs.has(tab.id));
      if (!created) return;
      pendingRename.current = null;
      startRename(created.id, pending.origin);
    } else {
      const created = groups.find(group => !pending.groups.has(group.id));
      if (!created) return;
      pendingRename.current = null;
      startGroupRename(created.id, created.name, pending.origin);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs, groups]);
  const groupNameProblem = (edit: {id:string;name:string}) =>
    !edit.name.trim() ? '그룹 이름을 입력하세요.' : groupNameTaken(edit.name, edit.id) ? '이미 사용 중인 그룹 이름입니다.' : null;
  /** Enter keeps an invalid name in the field with a message; blur commits a valid name
   *  (like tab rename) and otherwise reverts. */
  function finishGroupRename(edit: {id:string;name:string}, via: 'enter' | 'blur') {
    if (groupEditSettled.current) return;
    const problem = groupNameProblem(edit);
    if (problem && via === 'enter') { setGroupEditError(problem); return; }
    groupEditSettled.current = true;
    const current = groups.find(group => group.id === edit.id);
    if (!problem && current && edit.name.trim() !== current.name) onRenameGroup(edit.id, edit.name);
    else if (problem && edit.name.trim()) flash('이미 사용 중인 그룹 이름이라 이름 변경을 취소했습니다.');
    setGroupEdit(null);
    setGroupEditError(null);
    // Without this, focus was left on <body> once the name field was gone.
    returnFocusAfterRename(groupSelector(edit.id));
  }
  function cancelGroupRename(id: string) {
    groupEditSettled.current = true;
    setGroupEdit(null);
    setGroupEditError(null);
    returnFocusAfterRename(groupSelector(id));
  }

  const isAfter = (e: React.DragEvent<HTMLElement>) => {
    const rect=e.currentTarget.getBoundingClientRect();
    return orientation === 'vertical' ? e.clientY > rect.top+rect.height/2 : e.clientX > rect.left+rect.width/2;
  };
  const beginDrag = (e: React.DragEvent<HTMLElement>, kind:'tab'|'group', id:string) => {
    e.stopPropagation(); dragged.current={kind,id}; setMenu(null);
    e.dataTransfer.effectAllowed='move'; e.dataTransfer.setData('application/x-tiles-tab',`${kind}:${id}`);
  };
  const rootDrop = (e: React.DragEvent<HTMLElement>, targetId?:string, after=false) => {
    const source=dragged.current;if(!source)return;
    e.preventDefault();e.stopPropagation();
    if(source.kind==='group')onMoveGroup(source.id,targetId,after);
    else onMoveRoot(source.id,targetId,after);
    endDrag();
  };
  // First tab id of each root-level item (a lone tab or a group), in render order —
  // the keys of the insertion boundaries between them.
  const rootKeys = rootItemKeys(tabs.map(t => groups.some(group => group.id === t.groupId) ? t : {id:t.id}));
  /** "After A" and "before B" are the same slot. Show every slot as one bar in one place:
   *  root-level slots on the boundary between items, group slots on the top edge of the next row
   *  (the bottom edge only for the end of a group). The drop itself is unchanged. */
  const marker = ((): {id:string;after:boolean} | null => {
    if (!drop || drop.id.startsWith('root:') || drop.id.startsWith('inside:')) return drop;
    const rootSlot = (key: string, after: boolean) => ({id:`root:${after ? rootKeys[rootKeys.indexOf(key)+1] ?? 'end' : key}`,after:false});
    if (drop.id.startsWith('group:')) {
      const first=tabs.find(t => t.groupId === drop.id.slice(6));
      return first ? rootSlot(first.id,drop.after) : drop;
    }
    const t=tabs.find(tab => tab.id === drop.id);
    if (!t) return drop;
    const group=groups.find(group => group.id === t.groupId);
    if (!group) return rootSlot(t.id,drop.after);
    if (drop.after) {
      const members=tabs.filter(tab => tab.groupId === group.id);
      const next=members[members.indexOf(t)+1];
      if (next) return {id:next.id,after:false};
    }
    return drop;
  })();
  const boundary = (target?:Tab) => <div className={`tab-drop-boundary${target ? '' : ' tab-drop-end'}`}
    aria-hidden="true" data-root-before={target?.id ?? 'end'} data-drop={marker?.id === `root:${target?.id ?? 'end'}` ? 'before' : undefined}
    onDragOver={e=>{if(dragged.current){e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='move';showDrop({id:`root:${target?.id ?? 'end'}`,after:false});}}}
    onDrop={e=>rootDrop(e,target?.id)} />;
  /** The rail's top "+" inserts at the start, matching where it sits. Null when that is a no-op. */
  const topSlot = (): string | null => {
    const source=dragged.current,first=rootKeys[0];
    if (!source || !first) return null;
    const firstTab=tabs.find(tab => tab.id === first);
    if (source.kind === 'group') return firstTab?.groupId === source.id ? null : first;
    return source.id === first && !groups.some(group => group.id === firstTab?.groupId) ? null : first;
  };
  // Distance from the pointer to an element along the bar's axis (0 when inside).
  const axisDistance = (el: Element, e: React.DragEvent<HTMLElement>) => {
    const r=el.getBoundingClientRect(),p=orientation === 'vertical' ? e.clientY : e.clientX;
    const [start,end]=orientation === 'vertical' ? [r.top,r.bottom] : [r.left,r.right];
    return Math.max(start-p,0,p-end);
  };
  const nearest = <T extends Element>(items: Iterable<T>, e: React.DragEvent<HTMLElement>) => {
    let best: T | null = null, distance = Infinity;
    for (const item of items) { const d=axisDistance(item,e); if (d < distance) { best=item; distance=d; } }
    return best;
  };
  const tabDragOver = (e: React.DragEvent<HTMLElement>, t: Tab, after: boolean) => {
    const source=dragged.current;
    if (!source) return;
    // Hovering the dragged tab (or a tab of the dragged group) is a no-op drop; clear any stale marker.
    if (source.kind==='tab' && source.id===t.id || source.kind==='group' && source.id===t.groupId) { showDrop(null); return; }
    e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect='move';
    showDrop({id:source.kind==='group' && t.groupId ? `group:${t.groupId}` : t.id,after});
  };
  const tabDrop = (e: React.DragEvent<HTMLElement>, t: Tab, after: boolean) => {
    const source=dragged.current;if(!source)return;
    e.preventDefault();e.stopPropagation();
    if(source.kind==='group')onMoveGroup(source.id,t.id,after);
    else onMove(source.id,t.id,after);
    endDrag();
  };
  /** The gaps between group rows belong to the children list; resolve them to the nearest row. */
  const nearestChild = (e: React.DragEvent<HTMLElement>) => {
    const el=nearest(e.currentTarget.querySelectorAll<HTMLElement>(':scope > [data-tab-id]'),e);
    const t=el && tabs.find(tab => tab.id === el.dataset.tabId);
    if (!el || !t) return null;
    const r=el.getBoundingClientRect();
    return {t,after:orientation === 'vertical' ? e.clientY > r.top+r.height/2 : e.clientX > r.left+r.width/2};
  };
  /** The gaps between root rows belong to the strip; resolve them to the nearest insertion boundary
   *  instead of the end of the list, so the marker doesn't jump while crossing a gap. */
  const nearestBoundary = (e: React.DragEvent<HTMLElement>) => {
    const el=nearest(e.currentTarget.querySelectorAll<HTMLElement>(':scope > [data-root-before]'),e);
    const id=el?.dataset.rootBefore;
    return id && id !== 'end' ? id : undefined;
  };
  const renderTab = (t: Tab) => <TabItem key={t.id} tab={t} tabs={tabs}
    active={t.id === activeTabId} closable={closable} editing={editingTabId === t.id}
    focusable={t.id === focusableTabId}
    onSelect={() => onSelect(t.id)} onClose={() => onClose(t.id)}
    onStartRename={() => startRename(t.id,'mouse')} onCommitRename={name => commitRename(t.id,name)}
    onCancelRename={() => { setEditingTabId(null); returnFocusAfterRename(tabSelector(t.id)); }}
    onRejectRename={() => { setEditingTabId(null); flash('이미 사용 중인 탭 이름이라 이름 변경을 취소했습니다.'); returnFocusAfterRename(tabSelector(t.id)); }}
    onContextMenu={e => openContextMenu(t.id,e)}
    drag={{draggable:!editingTabId && !groupEdit,
      'data-tab-id': t.id,
      'data-drop':marker?.id === t.id ? (marker.after ? 'after' : 'before') : undefined,
      onDragStart:e => beginDrag(e,'tab',t.id),
      onDragEnd:endDrag,
      onDragOver:e => tabDragOver(e,t,isAfter(e)),
      onDrop:e => tabDrop(e,t,isAfter(e)),
    } as React.HTMLAttributes<HTMLDivElement>} />;

  const focusableTabId = visibleTabs.some(tab => tab.id === activeTabId) ? activeTabId : visibleTabs[0]?.id;
  const peekHeld = !!(menu || recentOpen || editingTabId || groupEdit || colorEdit);
  // Read live, not from the render that scheduled the close: "새 탭" in the add menu sits outside the
  // narrow overlay, so the pointer has already left it when the menu closes, and the rename only starts a
  // render later. A close decided in between would hide the list and blur the fresh name field, which
  // confirmed the default name.
  const peekHeldRef = useRef(peekHeld);
  peekHeldRef.current = peekHeld;
  const keepPeekOpen = () => {
    // A creation that never produced a tab/group must not pin the list open forever.
    const creating = !!pendingRename.current && Date.now() - pendingRename.current.at < 1500;
    if (peekHeldRef.current || creating || hovered.current) return true;
    // Keyboard focus (or an open editor) inside keeps it open; a tab merely clicked with the mouse does not.
    const dock = barRef.current?.parentElement;
    const active = document.activeElement as HTMLElement | null;
    return !!(dock && active && dock.contains(active) && (active.matches(':focus-visible') || active.matches('input')));
  };
  const maybeClosePeek = (delay = 280) => {
    if (keepPeekOpen()) return;
    const dock = barRef.current?.parentElement;
    window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => {
      if (keepPeekOpen()) return;
      setPeek(false);
      // The list is about to become hidden: hand focus back to the workspace instead of losing it.
      const focused = document.activeElement as HTMLElement | null;
      if (dock && focused && dock.contains(focused)) { focused.blur(); restoreFocusToActivePane(); }
    }, delay);
  };
  // A rename/menu that ended while the pointer was already outside closes the list (nothing else would).
  useEffect(() => { if (docked && peek && !peekHeld) maybeClosePeek(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peekHeld]);
  const menuTab = menu && !menu.groupId ? tabs.find(tab => tab.id === menu.tabId) : undefined;
  const menuGroup = menu?.groupId ? groups.find(group => group.id === menu.groupId) : undefined;

  const bar = (
    <div ref={barRef} className={`tab-bar tab-bar-${orientation}${docked ? ' tab-rail-collapsed' : ''}`}
      onContextMenu={e => { if ((e.target as Element).closest('.tab-item, .tab-group-header, button, input, .tab-context-menu, .recent-popover')) return; openAddMenu(e); }}>
      {orientation === 'vertical' && <div className="workspace-rail-header">
        <span className="workspace-rail-label">작업 공간</span>
        <button className="workspace-add" title={menu?.kind === 'add' ? undefined : "새 탭 또는 새 그룹"} aria-label="새로 만들기" aria-haspopup="menu" aria-expanded={menu?.kind === 'add'}
          onClick={e => openAddMenu(e, e.currentTarget.getBoundingClientRect())}
          onDragOver={e=>{if(!dragged.current)return;const slot=topSlot();if(!slot){showDrop(null);return;}e.preventDefault();e.dataTransfer.dropEffect='move';showDrop({id:`root:${slot}`,after:false});}}
          onDrop={e=>{const slot=topSlot();if(slot)rootDrop(e,slot);else endDrag();}}>+</button>
      </div>}
      <div ref={stripRef} className="tab-strip" onDragOver={e=>{if(dragged.current && e.target===e.currentTarget){e.preventDefault();e.dataTransfer.dropEffect='move';showDrop({id:`root:${nearestBoundary(e) ?? 'end'}`,after:false});}}}
        onDragLeave={e=>{if(dragged.current && !e.currentTarget.contains(e.relatedTarget as Node | null))showDrop(null);}}
        onDrop={e=>{if(e.target===e.currentTarget)rootDrop(e,nearestBoundary(e));}} role="tablist" aria-label="작업 탭" aria-orientation={orientation}
        onKeyDown={(e) => {
          // F2 renames the focused tab, or the group whose header button has focus. Only here, so the file
          // list's own F2 and the terminals are untouched.
          if (e.key === 'F2' && !e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
            const target = e.target as HTMLElement;
            const header = target.closest<HTMLElement>('.tab-group-header');
            const tabId = target.matches('.tab-item') ? target.dataset.tabId : undefined;
            const group = !tabId && header && target.parentElement === header && target.matches('button')
              ? groups.find(item => item.id === header.dataset.groupId) : undefined;
            if (tabId) { e.preventDefault(); startRename(tabId, 'keyboard'); }
            else if (group) { e.preventDefault(); startGroupRename(group.id, group.name, 'keyboard'); }
            return;
          }
          if (!(e.target as HTMLElement).matches('.tab-item')) return;
          if (e.ctrlKey && e.shiftKey && (e.key === 'PageUp' || e.key === 'PageDown')) {
            const id = (e.target as HTMLElement).dataset?.tabId;
            if (!id || !onShiftTab) return;
            e.preventDefault();
            onShiftTab(id, e.key === 'PageUp' ? -1 : 1);
            // Moving between a group and the root remounts the row; follow it with focus.
            setTimeout(() => barRef.current?.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)?.focus(), 0);
            return;
          }
          const previous = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
          const next = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
          const index = visibleTabs.findIndex(tab => tab.id === activeTabId);
          const destination = e.key === "Home" ? 0 : e.key === "End" ? visibleTabs.length - 1 : e.key === previous ? (index - 1 + visibleTabs.length) % visibleTabs.length : e.key === next ? (index + 1) % visibleTabs.length : -1;
          if (destination < 0) return;
          e.preventDefault(); onSelect(visibleTabs[destination].id);
          barRef.current?.querySelectorAll<HTMLElement>('.tab-item')[destination]?.focus();
        }}>
        {tabs.map((t,index) => {
          const group=groups.find(group => group.id === t.groupId);
          if (!group) return <Fragment key={`root-${t.id}`}>{boundary(t)}{renderTab(t)}</Fragment>;
          if (tabs.findIndex(tab => tab.groupId === group.id) !== index) return null;
          const members=tabs.filter(tab => tab.groupId === group.id);
          return <Fragment key={`root-group-${group.id}`}>{boundary(t)}<div className={`tab-group${members.some(tab=>tab.id === activeTabId) ? ' contains-active' : ''}`} role="presentation" data-color={group.color}
            data-drop={marker?.id === `group:${group.id}` ? (marker.after ? 'after' : 'before') : undefined}
            onDragOver={e=>{const source=dragged.current;if(!source || e.target!==e.currentTarget)return;
              if(source.kind==='group' && source.id===group.id){showDrop(null);return;}
              e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='move';showDrop({id:`group:${group.id}`,after:isAfter(e)});}}
            onDrop={e=>{if(e.target===e.currentTarget)rootDrop(e,t.id,isAfter(e));}}>
            <div className="tab-group-header" data-group-id={group.id} draggable={!editingTabId && !groupEdit && colorEdit !== group.id}
              onDragStart={e=>beginDrag(e,'group',group.id)} onDragEnd={endDrag}
              onContextMenu={e=>openContextMenu('',e,group.id)}
              onDragOver={e=>{const source=dragged.current;if(!source)return;
                // Hovering the dragged group's own header is a no-op drop: clear any stale marker.
                if(source.kind==='group'&&source.id===group.id){showDrop(null);return;}
                e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='move';showDrop({id:source.kind==='group' ? `group:${group.id}` : `inside:${group.id}`,after:isAfter(e)});}}
              data-drop-inside={marker?.id === `inside:${group.id}` || undefined}
              onDrop={e=>{const source=dragged.current;if(source){e.preventDefault();e.stopPropagation();if(source.kind==='group')onMoveGroup(source.id,t.id,isAfter(e));else onAssignGroup(source.id,group.id);endDrag();}}}>
              {groupEdit?.id === group.id ? <span className="tab-name-editor tab-group-name-editor"><input className="tab-group-name-input" aria-label="그룹 이름" autoFocus onFocus={e=>e.currentTarget.select()} value={groupEdit.name}
                aria-invalid={!groupEdit.name.trim() || groupNameTaken(groupEdit.name,group.id)}
                aria-describedby={groupEditError || groupNameTaken(groupEdit.name,group.id) ? `tab-group-name-error-${group.id}` : undefined}
                onChange={e=>{setGroupEditError(null);setGroupEdit({id:group.id,name:e.target.value});}}
                onKeyDown={e=>{e.stopPropagation();if(e.key === 'Escape')cancelGroupRename(group.id);
                  if(e.key === 'Enter' && !e.nativeEvent.isComposing){e.preventDefault();finishGroupRename(groupEdit,'enter');}}}
                onBlur={()=>finishGroupRename(groupEdit,'blur')} />
                {(groupEditError || groupNameTaken(groupEdit.name,group.id)) && <span className="tab-name-error" id={`tab-group-name-error-${group.id}`} role="alert">{groupNameTaken(groupEdit.name,group.id) ? '이미 사용 중인 그룹 이름입니다.' : groupEditError}</span>}</span> : <button className="tab-group-toggle" aria-expanded={!group.collapsed} aria-keyshortcuts="F2"
                  aria-label={`${group.name} 그룹 ${group.collapsed ? '펼치기' : '접기'} (${members.length}개 탭)`}
                  onClick={()=>onToggleGroup(group.id)}>
                  <span aria-hidden="true">{group.collapsed ? '▸' : '▾'}</span><svg className="tab-group-folder" width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M2 6V4a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6Z" stroke="currentColor" strokeWidth="1.4" fill="currentColor" fillOpacity=".12"/><path d="M2 7h16" stroke="currentColor" strokeWidth="1.4"/></svg><span className="tab-group-label">{group.name}</span><span className="tab-group-count">{members.length}</span>
                </button>}
              <button className="tab-group-color" aria-label={`${group.name} 그룹 색상 변경`} title="그룹 색상" aria-expanded={colorEdit === group.id}
                onClick={()=>setColorEdit(current=>current === group.id ? null : group.id)}><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><path d="M8 1.5a6.5 6.5 0 1 0 0 13c.9 0 1.4-.6 1.4-1.3 0-.4-.2-.7-.4-1-.2-.3-.4-.6-.4-1 0-.7.6-1.3 1.3-1.3h1.5a3 3 0 0 0 3-3C14.4 3.9 11.5 1.5 8 1.5Z"/><circle cx="4.8" cy="7.2" r=".9" fill="currentColor" stroke="none"/><circle cx="7.2" cy="4.6" r=".9" fill="currentColor" stroke="none"/><circle cx="10.6" cy="5.4" r=".9" fill="currentColor" stroke="none"/></svg></button>
              {colorEdit === group.id && <div className="tab-group-colors" role="group" aria-label={`${group.name} 그룹 색상`} ref={colorRef}
                onKeyDown={e=>{
                  colorPopup.onKeyDown(e);
                  const swatches=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('.tab-group-swatch')];
                  const index=swatches.indexOf(document.activeElement as HTMLButtonElement);
                  const next=e.key === 'ArrowRight' || e.key === 'ArrowDown' ? index+1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? index-1 : e.key === 'Home' ? 0 : e.key === 'End' ? swatches.length-1 : null;
                  if(next === null)return;
                  e.preventDefault();swatches[(next+swatches.length)%swatches.length]?.focus();
                }}
                onBlur={e=>{
                  const to=e.relatedTarget as HTMLElement | null;
                  if(to && (e.currentTarget.contains(to) || to === e.currentTarget.previousElementSibling))return;
                  setColorEdit(null);
                }}>
                {TAB_GROUP_COLORS.map((color,i)=><button key={color} className="tab-group-swatch" data-color={color}
                  aria-label={TAB_GROUP_COLOR_LABELS[color]} title={TAB_GROUP_COLOR_LABELS[color]} aria-pressed={group.color === color}
                  autoFocus={group.color ? group.color === color : i === 0}
                  onClick={e=>{onSetGroupColor(group.id,color);setColorEdit(null);(e.currentTarget.parentElement?.previousElementSibling as HTMLElement | null)?.focus();}} />)}
              </div>}
              <button className="tab-group-rename" aria-label={`${group.name} 그룹 이름 변경`} title="그룹 이름 변경 (F2)" onClick={e=>startGroupRename(group.id,group.name,clickOrigin(e))}><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden="true"><path d="M10.8 2.7 13.3 5.2 5.6 12.9 2.5 13.5 3.1 10.4Z"/><path d="m9.4 4.1 2.5 2.5"/></svg></button>
              <button className="tab-group-remove" aria-label={`${group.name} 그룹 해제`} title="그룹 해제 · 탭은 유지" onClick={()=>onDissolveGroup(group.id)}><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/></svg></button>
            </div>
            {!group.collapsed && <div className="tab-group-children"
              onDragOver={e=>{if(e.target!==e.currentTarget)return;const hit=nearestChild(e);if(hit)tabDragOver(e,hit.t,hit.after);}}
              onDrop={e=>{if(e.target!==e.currentTarget)return;const hit=nearestChild(e);if(hit)tabDrop(e,hit.t,hit.after);}}>{members.map(renderTab)}</div>}
          </div></Fragment>;
        })}
        {boundary()}
        {orientation === 'horizontal' && <button className="tab-add" title={menu?.kind === 'add' ? undefined : "새 탭 또는 새 그룹"} aria-label="새로 만들기" aria-haspopup="menu" aria-expanded={menu?.kind === 'add'}
          onClick={e => openAddMenu(e, e.currentTarget.getBoundingClientRect())}
          onDragOver={e=>{if(dragged.current){e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='move';showDrop({id:'root:end',after:false});}}} onDrop={e=>rootDrop(e)}>+</button>}
      </div>

      <div className="tab-spacer" data-tauri-drag-region />

      <div className="tab-recent-wrap">
        <button
          className={`recent-btn ${recentOpen ? "active" : ""}`}
          title="최근 닫은 탭"
          onClick={() => setRecentOpen((v) => !v)}
          aria-haspopup="menu" aria-expanded={recentOpen}
          disabled={recent.length === 0}
        >
          <span aria-hidden="true">↻</span><span className="recent-label">최근 닫은 탭</span> {recent.length > 0 && <span className="recent-count">{recent.length}</span>}
        </button>
        {recentOpen && (
          <div className="recent-popover" role="menu" aria-label="최근 닫은 탭" ref={recentRef} onKeyDown={recentPopup.onKeyDown}>
            <div className="recent-popover-label">최근 닫은 탭</div>
            {recent.length === 0 && <div className="recent-empty">비어 있음</div>}
            {recent.map((r) => (
              <button
                key={r.closedAt}
                className="recent-item"
                role="menuitem"
                onClick={() => {
                  onRestoreRecent(r.closedAt);
                  setRecentOpen(false);
                }}
              >
                <span className="recent-item-name">{r.name}</span>
                <span className="recent-item-meta">
                  {r.layout.split} · {r.layout.panes.length}개 패널
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {orientation === 'vertical' && onToggleCollapsed && <button className="workspace-rail-toggle" title={collapsed ? '탭 영역을 항상 표시' : '탭 영역 접기 · 가장자리에 마우스를 올리면 열림'} aria-label={collapsed ? '탭 영역 펼치기' : '탭 영역 접기'} aria-expanded={!collapsed} onClick={() => { setPeek(false); onToggleCollapsed(); }}>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M7.5 3.5v13"/><path d={collapsed ? 'm11 8 2 2-2 2' : 'm13 8-2 2 2 2'}/></svg>
        <span>{collapsed ? '항상 표시' : '탭 접기'}</span>
      </button>}

      {notice && <div className="tab-bar-notice" role="status">{notice}</div>}

      {menu && (
        <div
          ref={menuRef}
          className="tab-context-menu"
          role="menu"
          aria-label={menu.kind === 'add' ? '새로 만들기' : menuGroup ? `${menuGroup.name} 그룹 메뉴` : '탭 메뉴'}
          style={{ left: fixedCoord(menu.x), top: fixedCoord(menu.y) }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={menuKeyDown}
        >
          {menu.kind === 'add' ? <>
            <button className="tab-ctx-item tab-ctx-icon-item" role="menuitem" onClick={e => createAndRename('tab', clickOrigin(e))}>
              <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M5 2h6l4 4v12H5Z"/><path d="M11 2v5h4"/></svg>새 탭
            </button>
            {onAddGroup && <button className="tab-ctx-item tab-ctx-icon-item" role="menuitem" onClick={e => createAndRename('group', clickOrigin(e))}>
              <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M2 6V4a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6Z"/><path d="M2 7h16"/></svg>새 그룹
            </button>}
          </> : menuGroup ? <>
            {onAddToGroup && <>
              <button className="tab-ctx-item tab-ctx-icon-item" role="menuitem" title={`${menuGroup.name} 그룹에 새 탭 추가`} onClick={e => createAndRename('tab', clickOrigin(e), menuGroup.id)}>
                <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M5 2h6l4 4v12H5Z"/><path d="M11 2v5h4"/></svg>새 탭
              </button>
              <div className="tab-ctx-sep" />
            </>}
            {/* The collapsed rail hides the header's color/rename/remove buttons; keep them reachable here. */}
            <button className="tab-ctx-item" role="menuitem" onClick={() => { onToggleGroup(menuGroup.id); setMenu(null); }}>
              {menuGroup.collapsed ? '그룹 펼치기' : '그룹 접기'}
            </button>
            <button className="tab-ctx-item" role="menuitem" onClick={e => startGroupRename(menuGroup.id, menuGroup.name, clickOrigin(e))}>그룹 이름 변경</button>
            <div className="tab-ctx-sep" />
            <div className="tab-ctx-label">그룹 색상</div>
            <div className="tab-ctx-swatches" role="group" aria-label={`${menuGroup.name} 그룹 색상`}>
              {TAB_GROUP_COLORS.map(color => <button key={color} className="tab-ctx-swatch tab-group-swatch" data-color={color}
                aria-label={TAB_GROUP_COLOR_LABELS[color]} title={TAB_GROUP_COLOR_LABELS[color]} aria-pressed={menuGroup.color === color}
                onClick={() => { onSetGroupColor(menuGroup.id, color); setMenu(null); }} />)}
            </div>
            <div className="tab-ctx-sep" />
            <button className="tab-ctx-item" role="menuitem" title="그룹만 없애고 탭은 그대로 둡니다" onClick={() => { onDissolveGroup(menuGroup.id); setMenu(null); }}>
              그룹 해제 (탭 유지)
            </button>
          </> : <>
          <button
            className="tab-ctx-item" role="menuitem"
            onClick={e => startRename(menu.tabId, clickOrigin(e))}
          >
            이름 변경
          </button>
          {/* 분할 변경 — PreSplitChooser 가 "나중에 변경할 수 있어요"라고
              안내하는데 정작 바꿀 수단이 없었다(switchSplit 은 호출부 0개). */}
          {/* No move or group items here: a tab is reordered and joins, leaves or changes groups by dragging
              (Ctrl+Shift+PageUp/PageDown still moves the focused tab one step). */}
          <div className="tab-ctx-sep" />
          <div className="tab-ctx-label">분할 변경</div>
          <div className="tab-ctx-splits">
            {SPLIT_KINDS.map((k) => {
              const current = menuTab?.splitChosen !== false && menuTab?.layout.split === k;
              return (
                <button
                  key={k}
                  className="tab-ctx-split"
                  aria-pressed={current}
                  disabled={current}
                  onClick={() => { onChangeSplit(menu.tabId, k); setMenu(null); }}
                  title={current ? `현재 분할(${k})` : `${k} 로 변경 — 열려 있는 패널 내용은 사라집니다`}
                >
                  {k}
                </button>
              );
            })}
          </div>
          <div className="tab-ctx-sep" />
          <button
            className="tab-ctx-item" role="menuitem"
            disabled={!closable}
            onClick={() => {
              if (closable) onClose(menu.tabId);
              setMenu(null);
            }}
          >
            탭 닫기
          </button>
          </>}
        </div>
      )}
    </div>
  );

  if (!docked) return bar;
  const activeName = tabs.find(tab => tab.id === activeTabId);
  return (
    <div className="tab-rail-dock" data-peek={peek || undefined}
      onMouseEnter={() => { hovered.current = true; if (hoverArmed.current) schedulePeek(true, 120); }}
      onMouseMove={e => { if (hoverArmed.current || e.clientX > e.currentTarget.getBoundingClientRect().right + 2) return; hoverArmed.current = true; schedulePeek(true, 120); }}
      onMouseLeave={() => { hovered.current = false; hoverArmed.current = true; maybeClosePeek(); }}
      onDragEnter={() => { window.clearTimeout(peekTimer.current); setPeek(true); }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) { hovered.current = false; maybeClosePeek(400); } }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) maybeClosePeek(120); }}
      onKeyDown={e => { if (e.key === 'Escape' && peek && !peekHeld) { e.stopPropagation(); setPeek(false); (e.currentTarget.querySelector('.tab-rail-handle') as HTMLElement | null)?.focus(); } }}>
      <button className="tab-rail-handle" aria-label="탭 목록 열기" aria-expanded={peek}
        title={activeName ? `탭 목록 · 현재: ${tabLabel(activeName)}` : '탭 목록'}
        onClick={() => { window.clearTimeout(peekTimer.current); setPeek(true);
          requestAnimationFrame(() => barRef.current?.querySelector<HTMLElement>('.tab-item[tabindex="0"]')?.focus()); }} />
      {bar}
    </div>
  );
});
export default TabBar;
