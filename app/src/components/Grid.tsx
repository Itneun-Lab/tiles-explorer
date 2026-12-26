import { CSSProperties, lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LayoutState, PaneState, PaneType, SPLIT_GRID } from "../types";
import type { CliKind } from "../types";
import { Theme } from "../state/theme";
import { planMerge } from "../state/layout";
import { fixedCoord } from "../state/uiprefs";
import FolderPane from "../panes/FolderPane";
import ViewPane from "../panes/ViewPane";
import EmptyChooser from "./EmptyChooser";
import { usePopup } from "./usePopup";

// CmdPane 은 cmd-lib → xterm(~282KB) 체인을 정적으로 끌어온다. lazy 로 분리해
// cmd 패널을 실제로 열 때만 그 청크가 로드되도록 한다(초기 entry 번들 다이어트).
const CmdPane = lazy(() => import("../panes/CmdPane"));
// Pane objects and TabGrid callbacks are immutable/stable. Isolate siblings
// when one pane navigates or grid selection changes; local state still updates.
const MemoFolderPane = memo(FolderPane);
const MemoViewPane = memo(ViewPane);
const MemoCmdPane = memo(CmdPane);

interface Props {
  active?: boolean;
  retainViewers?: boolean;
  layout: LayoutState;
  theme: Theme;
  onPathChange: (paneId: string, path: string) => void;
  onPickType: (paneId: string, type: Exclude<PaneType, "empty">, cli?: CliKind) => void;
  onReconfigure: (paneId: string) => void;
  onOpenCmd: (sourcePaneId: string, cli: CliKind) => void;
  onMerge: (paneIds: string[]) => void;
  onUnmerge: (paneIds: string[]) => void;
  onThemeChange: (t: Theme) => void;
  onSetPath: (paneId: string, path: string) => void;
  onOpenLinked: (paneId:string, kind:'preview'|'folder', path:string) => void;
  onPreviewSelection: (paneId:string, path:string|null) => void;
  onPreviewLock: (paneId:string, locked:boolean|null) => void;
}

function cellStyle(pane: PaneState): CSSProperties {
  return {
    gridRow: `${pane.rowStart + 1} / span ${pane.rowSpan}`,
    gridColumn: `${pane.colStart + 1} / span ${pane.colSpan}`,
  };
}

interface DragRange {
  startRow: number; startCol: number;
  endRow: number; endCol: number;
}

function makeRect(a: { row: number; col: number }, b: { row: number; col: number }): DragRange {
  return {
    startRow: Math.min(a.row, b.row),
    startCol: Math.min(a.col, b.col),
    endRow: Math.max(a.row, b.row),
    endCol: Math.max(a.col, b.col),
  };
}

function panesInRange(panes: PaneState[], range: DragRange): PaneState[] {
  return panes.filter((p) => {
    const pr1 = p.rowStart + p.rowSpan - 1;
    const pc1 = p.colStart + p.colSpan - 1;
    return (
      p.rowStart <= range.endRow &&
      pr1 >= range.startRow &&
      p.colStart <= range.endCol &&
      pc1 >= range.startCol
    );
  });
}

const Grid = memo(function Grid({
  active = true,
  retainViewers = true,
  layout,
  theme,
  onPathChange,
  onPickType,
  onReconfigure,
  onOpenCmd,
  onMerge,
  onUnmerge,
  onThemeChange,
  onSetPath,
  onOpenLinked,
  onPreviewSelection,
  onPreviewLock,
}: Props) {
  const { cols, rows } = SPLIT_GRID[layout.split];
  const style: CSSProperties = {
    gridTemplateColumns: `repeat(${cols}, 1fr)`,
    gridTemplateRows: `repeat(${rows}, 1fr)`,
  };

  const gridRef = useRef<HTMLDivElement>(null);
  const [dragStart, setDragStart] = useState<{ row: number; col: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ row: number; col: number } | null>(null);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  // Anchor for the fab cluster — set to the mouse position at the moment the
  // selection commits (mouseup or single click).
  /** `menu`: opened by right-click (merge + unmerge); otherwise by a left drag (merge only). */
  const [fabAnchor, setFabAnchor] = useState<{ x: number; y: number; menu?: boolean } | null>(null);

  const dragRange = useMemo(
    () => (dragStart && dragCurrent ? makeRect(dragStart, dragCurrent) : null),
    [dragStart, dragCurrent],
  );

  /** Live drag selection — only EMPTY cells inside the drag rect. Occupied
   *  panes (folder / cmd / view) are explicitly excluded because they own
   *  their click semantics (file rows, terminal focus, viewer surface), and
   *  the user shouldn't accidentally tear them down by sweeping the cursor.
   *  As a consequence, single-clicking an empty cell still produces a
   *  one-cell selection (visual feedback only — no fab actions). */
  const dragPaneIds = useMemo(() => {
    if (!dragRange) return new Set<string>();
    return new Set(
      panesInRange(layout.panes, dragRange)
        .filter((p) => p.type === "empty")
        .map((p) => p.id),
    );
  }, [dragRange, layout.panes]);

  /** Visible selection — live drag wins; otherwise the settled selection from
   *  the last mouseup or click. */
  const visibleSelection = useMemo(() => {
    if (dragPaneIds.size > 0) return dragPaneIds;
    return selection;
  }, [dragPaneIds, selection]);

  /** What actions are available on the current selection. */
  const actions = useMemo(() => {
    if (visibleSelection.size === 0) {
      return { canMerge: false, canUnmerge: false, mergedCount: 0, rect: null as DragRange | null };
    }
    const panes = layout.panes.filter((p) => visibleSelection.has(p.id));
    const mergedCount = panes.filter((p) => p.rowSpan > 1 || p.colSpan > 1).length;
    const plan = planMerge(layout, [...visibleSelection]);
    return {
      canMerge: panes.length >= 2 && !!plan,
      canUnmerge: mergedCount > 0,
      mergedCount,
      rect: plan
        ? {
            startRow: plan.rowStart,
            startCol: plan.colStart,
            endRow: plan.rowStart + plan.rowSpan - 1,
            endCol: plan.colStart + plan.colSpan - 1,
          }
        : panes.reduce<DragRange | null>((acc, p) => {
            const r0 = p.rowStart;
            const c0 = p.colStart;
            const r1 = r0 + p.rowSpan - 1;
            const c1 = c0 + p.colSpan - 1;
            if (!acc) return { startRow: r0, startCol: c0, endRow: r1, endCol: c1 };
            return {
              startRow: Math.min(acc.startRow, r0),
              startCol: Math.min(acc.startCol, c0),
              endRow: Math.max(acc.endRow, r1),
              endCol: Math.max(acc.endCol, c1),
            };
          }, null),
    };
  }, [visibleSelection, layout]);

  // Reset state on layout structural changes (split swap or pane add/remove).
  useEffect(() => {
    setDragStart(null);
    setDragCurrent(null);
    setSelection(new Set());
    setFabAnchor(null);
  }, [layout.split, layout.panes.length]);

  // Esc + click-outside dismissal of the settled selection.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelection(new Set());
        setDragStart(null);
        setDragCurrent(null);
      }
    };
    const onDocMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const t = e.target as HTMLElement | null;
      if (!t) return;
      // Only the selection fab itself preserves the selection. Clicking ANY
      // pane button / chrome / content area clears it — so the user can
      // immediately go interact with a pane after deciding not to merge.
      if (t.closest(".selection-fab")) return;
      setSelection(new Set());
      setFabAnchor(null);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDocMouseDown, true);
    const blurHandler = () => {
      setSelection(new Set());
      setFabAnchor(null);
    };
    window.addEventListener("blur", blurHandler);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDocMouseDown, true);
      window.removeEventListener("blur", blurHandler);
    };
  }, []);

  function onPaneMouseDown(pane: PaneState, e: React.MouseEvent) {
    if (e.button !== 0) return;
    // Drag/click selection only starts on EMPTY cells. Folder/cmd cells have
    // their own click semantics (file row selection, terminal focus); we
    // don't intercept those. To pull a folder/cmd cell into a selection, the
    // user drags from an adjacent empty cell across it.
    if (pane.type !== "empty") return;
    const target = e.target as HTMLElement;
    if (target.closest("button")) return; // pills, etc.
    e.preventDefault();
    setSelection(new Set());
    setDragStart({ row: pane.rowStart, col: pane.colStart });
    setDragCurrent({ row: pane.rowStart, col: pane.colStart });
  }

  function onPaneMouseEnter(pane: PaneState) {
    if (!dragStart) return;
    // The drag rect still extends across the cursor's path — dragPaneIds
    // filters down to empty cells, but we keep the geometric rect updating so
    // the highlight reflects the natural mouse position.
    setDragCurrent({ row: pane.rowStart, col: pane.colStart });
  }

  function commitDragSelection(e: React.MouseEvent) {
    if (!dragStart || !dragCurrent) {
      setDragStart(null);
      setDragCurrent(null);
      return;
    }
    const ids = new Set(dragPaneIds); // empty-cells-only (see dragPaneIds memo)
    setDragStart(null);
    setDragCurrent(null);
    // Always settle into the dragged-cell selection — including the single-
    // cell case where the user clicked an empty pane surrounded by occupied
    // ones. The fab mounts when there's something actionable: a merge plan
    // for 2+ empties, OR an unmerge candidate (a merged cell in selection,
    // even by itself).
    setSelection(ids);
    if (ids.size === 0) {
      setFabAnchor(null);
      return;
    }
    const plan = planMerge(layout, [...ids]);
    const canMerge = ids.size >= 2 && !!plan;
    // A left drag only offers merging; unmerge lives on the right-click menu (onPaneContextMenu)
    // so clicking a merged cell doesn't pop "병합 해제" every time.
    if (canMerge) {
      setFabAnchor({ x: e.clientX, y: e.clientY });
    } else {
      setFabAnchor(null);
    }
  }

  /** Right-click: merge/unmerge menu for the clicked empty cell, or for the current
   *  selection when the click lands inside it. Other panes keep their own menus. */
  function onPaneContextMenu(pane: PaneState, e: React.MouseEvent) {
    const inSelection = selection.has(pane.id);
    if (pane.type !== "empty" && !inSelection) return;
    const ids = inSelection ? selection : new Set([pane.id]);
    const selected = layout.panes.filter((p) => ids.has(p.id));
    const hasMerged = selected.some((p) => p.rowSpan > 1 || p.colSpan > 1);
    const canMerge = ids.size >= 2 && !!planMerge(layout, [...ids]);
    if (!hasMerged && !canMerge) return;
    e.preventDefault();
    e.stopPropagation();
    setSelection(new Set(ids));
    setFabAnchor({ x: e.clientX, y: e.clientY, menu: true });
  }

  function doMerge() {
    onMerge([...visibleSelection]);
    setSelection(new Set());
    setFabAnchor(null);
  }
  function doUnmergeAll() {
    const mergedIds = layout.panes
      .filter((p) => visibleSelection.has(p.id))
      .filter((p) => p.rowSpan > 1 || p.colSpan > 1)
      .map((p) => p.id);
    if (mergedIds.length === 0) return;
    onUnmerge(mergedIds);
    setSelection(new Set());
    setFabAnchor(null);
  }

  /** Anchor the fab cluster at the cursor (context-menu feel), clamped so it
   *  doesn't fall off the viewport edge. The cluster has translate offsets in
   *  CSS so it sits just below-right of the cursor. */
  const fabStyle = useMemo<CSSProperties | null>(() => {
    if (!fabAnchor) return null;
    const margin = 8;
    const x = Math.max(margin, Math.min(fabAnchor.x, window.innerWidth - margin));
    const y = Math.max(margin, Math.min(fabAnchor.y, window.innerHeight - margin));
    // 실좌표(clientX/innerWidth 공간)에서 클램프한 뒤 fixed 좌표로 변환(zoom 상쇄).
    return { left: `${fixedCoord(x)}px`, top: `${fixedCoord(y)}px` };
  }, [fabAnchor]);

  const canUnmergeHere = actions.canUnmerge && !!fabAnchor?.menu;
  const showFab = (actions.canMerge || canUnmergeHere) && !!fabStyle;
  // The anchor clamp above only keeps the cursor point on screen; the popover itself
  // extends right/down from it. Measure and pull it back inside the viewport.
  const fabRef = useRef<HTMLDivElement>(null);
  // Esc dismisses the merge/unmerge popup first (and only it), without reaching a pane underneath;
  // a right-click menu also takes focus so the keyboard can reach it.
  const fabPopup = usePopup({
    open: showFab && !!fabStyle,
    onClose: () => { setSelection(new Set()); setDragStart(null); setDragCurrent(null); setFabAnchor(null); },
    ref: fabRef,
    focus: fabAnchor?.menu ? 'button' : false,
  });
  useLayoutEffect(() => {
    const node = fabRef.current;
    if (!node) return;
    node.style.transform = "";
    const rect = node.getBoundingClientRect(), margin = 8;
    const x = Math.max(margin, Math.min(rect.left, window.innerWidth - rect.width - margin));
    const y = Math.max(margin, Math.min(rect.top, window.innerHeight - rect.height - margin));
    if (x === rect.left && y === rect.top) return;
    node.style.transform = "none";
    node.style.left = `${fixedCoord(x)}px`;
    node.style.top = `${fixedCoord(y)}px`;
  }, [fabStyle, showFab, actions.canMerge, canUnmergeHere]);

  return (
    <div
      className="grid-area"
      ref={gridRef}
      style={style}
      onMouseUp={commitDragSelection}
      onMouseLeave={commitDragSelection}
    >
      {layout.panes.map((pane) => {
        const isMerged = pane.rowSpan > 1 || pane.colSpan > 1;
        const isHighlighted = visibleSelection.has(pane.id);
        return (
          <div
            key={pane.id}
            data-pane-id={pane.id}
            className={`pane-cell pane-${pane.type} ${isHighlighted ? "drag-target" : ""} ${isMerged ? "merged" : ""}`}
            style={cellStyle(pane)}
            onMouseDown={(e) => onPaneMouseDown(pane, e)}
            onMouseEnter={() => onPaneMouseEnter(pane)}
            onContextMenuCapture={(e) => onPaneContextMenu(pane, e)}
          >
            {/* cmd / view panes carry their own top bar with the ⋮ menu — no
                corner overlay needed. */}
            {pane.type === "empty" && (
              <EmptyChooser onPick={(t, cli) => onPickType(pane.id, t, cli)} />
            )}
            {pane.type === "folder" && (
              <MemoFolderPane
                onOpenLinked={onOpenLinked}
                onPreviewSelection={onPreviewSelection}
                pane={pane}
                theme={theme}
                onPathChange={onPathChange}
                onOpenCmd={onOpenCmd}
                onReconfigure={onReconfigure}
                onThemeChange={onThemeChange}
              />
            )}
            {pane.type === "cmd" && (
              <Suspense fallback={null}>
                <MemoCmdPane
                  pane={pane}
                  theme={theme}
                  onThemeChange={onThemeChange}
                  onReconfigure={onReconfigure}
                />
              </Suspense>
            )}
            {pane.type === "view" && retainViewers && (
              <MemoViewPane
                previewSourceLabel={layout.panes.find(source => source.id === pane.previewSourceId)?.path}
                onPreviewLock={onPreviewLock}
                active={active}
                pane={pane}
                theme={theme}
                onSetPath={onSetPath}
                onReconfigure={onReconfigure}
              />
            )}
          </div>
        );
      })}

      {showFab && fabStyle && (
        <div ref={fabRef} className="selection-fab" style={fabStyle} role={fabAnchor?.menu ? "menu" : "group"} aria-label="셀 병합" onKeyDown={fabPopup.onKeyDown}>
          {actions.canMerge && (
            <button className="fab-btn fab-merge" role={fabAnchor?.menu ? "menuitem" : undefined} onClick={doMerge}>
              ⊞ {actions.mergedCount > 0 ? "전체 병합" : "병합"}
            </button>
          )}
          {canUnmergeHere && (
            <button className="fab-btn fab-unmerge" role={fabAnchor?.menu ? "menuitem" : undefined} onClick={doUnmergeAll}>
              ⊟ {actions.mergedCount > 1 ? `병합 ${actions.mergedCount}개 모두 해제` : "병합 해제"}
            </button>
          )}
        </div>
      )}
    </div>
  );
});

export default Grid;
