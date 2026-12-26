import { preserveRecovery, restoreChanged, restoreLayout } from "./restore";
import {
  LayoutState,
  PaneState,
  PaneType,
  SplitKind,
  SPLIT_CELLS,
  SPLIT_GRID,
} from "../types";
import type { CliKind } from "../types";

const STORAGE_KEY = "tiles-explorer:layout:v1";

// ─── Geometry helpers ──────────────────────────────────────────────────────

function positionForIndex(split: SplitKind, idx: number): { row: number; col: number } {
  const { cols } = SPLIT_GRID[split];
  return { row: Math.floor(idx / cols), col: idx % cols };
}

function makePaneAt(id: string, row: number, col: number, type: PaneType = "empty", path = ""): PaneState {
  return { id, type, path, rowStart: row, colStart: col, rowSpan: 1, colSpan: 1 };
}

function freshLayoutPanes(split: SplitKind, startingId: number): { panes: PaneState[]; nextId: number } {
  const count = SPLIT_CELLS[split];
  const panes: PaneState[] = [];
  let next = startingId;
  for (let i = 0; i < count; i++) {
    const { row, col } = positionForIndex(split, i);
    panes.push(makePaneAt(`p${next}`, row, col, "empty", ""));
    next++;
  }
  return { panes, nextId: next };
}

// ─── Defaults & persistence ────────────────────────────────────────────────

/** First-launch / migration baseline — two ready-to-navigate folder panes.
 *  New tabs created during normal usage go through PreSplitChooser instead. */
export function defaultLayout(): LayoutState {
  let id = 0;
  const panes: PaneState[] = [
    { id: `p${id++}`, type: "folder", path: "", rowStart: 0, colStart: 0, rowSpan: 1, colSpan: 1 },
    { id: `p${id++}`, type: "folder", path: "", rowStart: 0, colStart: 1, rowSpan: 1, colSpan: 1 },
  ];
  return { version: 3, split: "1x2", panes, nextPaneId: id };
}

/** Build an all-empty layout for a given split — used when a new tab confirms
 *  its split selection, or when switchSplit resets the grid. */
export function emptyLayout(split: SplitKind, startingId: number = 0): LayoutState {
  const { panes, nextId } = freshLayoutPanes(split, startingId);
  return { version: 3, split, panes, nextPaneId: nextId };
}

export function loadLayout(): LayoutState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultLayout();
    try {
      const parsed: unknown = JSON.parse(raw);
      const restored = restoreLayout(parsed);
      if (restoreChanged(restored, parsed)) preserveRecovery(STORAGE_KEY, raw);
      return restored ?? defaultLayout();
    } catch {
      preserveRecovery(STORAGE_KEY, raw);
      return defaultLayout();
    }
  } catch {
    return defaultLayout();
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
export function saveLayout(state: LayoutState): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // swallow
    }
  }, 150);
}

// ─── Mutations ─────────────────────────────────────────────────────────────

export function switchSplit(prev: LayoutState, next: SplitKind): LayoutState {
  // Same split: nothing to rebuild. Resetting here would silently wipe every pane.
  if (prev.split === next) return prev;
  // Split change always resets the grid — merges are blown away, base cells.
  const { panes, nextId } = freshLayoutPanes(next, prev.nextPaneId);
  return { version: 3, split: next, panes, nextPaneId: nextId };
}

export function updatePanePath(
  state: LayoutState,
  paneId: string,
  path: string,
): LayoutState {
  const pane = state.panes.find(p => p.id === paneId);
  if (!pane || pane.path === path) return state;
  return {
    ...state,
    panes: state.panes.map((p) => (p.id === paneId ? { ...p, path } : p)),
  };
}

export function setPaneType(
  state: LayoutState,
  paneId: string,
  type: PaneType,
  path: string = "",
  cli?: CliKind,
): LayoutState {
  return {
    ...state,
    // cli 는 항상 덮어쓴다 — 'cmd' 로 바꿀 땐 선택한 백엔드를, 그 외 타입으로
    // 바꿀 땐 undefined 로 비워 이전 cmd 백엔드가 남지 않게 한다.
    panes: state.panes.map((p) =>
      p.id === paneId ? { ...p, type, path, cli, previewSourceId:undefined, previewLocked:undefined } : p,
    ),
  };
}

export function openCmdInPane(
  state: LayoutState,
  targetPaneId: string,
  initialPath: string,
  cli?: CliKind,
): LayoutState {
  // 교체 시 새 pane id 를 발급한다 — 대상 셀이 이미 cmd 패널이면 id(=React key)가
  // 그대로라 CmdPane/PTY 가 재마운트되지 않아 기존 터미널이 남는다("아무 일도 안
  // 일어남"). 새 id 로 기존 패널은 언마운트(PTY 정리)되고 새 백엔드로 열린다.
  let nextId = state.nextPaneId;
  const panes: PaneState[] = state.panes.map((p) =>
    p.id === targetPaneId
      ? { ...p, id: `p${nextId}`, type: "cmd", path: initialPath, cli }
      : p,
  );
  return { ...state, panes, nextPaneId: nextId + 1 };
}

export function clearPane(state: LayoutState, paneId: string): LayoutState {
  return setPaneType(state, paneId, "empty", "");
}

// ─── Merge / unmerge ───────────────────────────────────────────────────────

/** Cells covered by a pane, expressed as "r,c" strings. */
function paneCells(pane: PaneState): string[] {
  const out: string[] = [];
  for (let r = 0; r < pane.rowSpan; r++) {
    for (let c = 0; c < pane.colSpan; c++) {
      out.push(`${pane.rowStart + r},${pane.colStart + c}`);
    }
  }
  return out;
}

/** Given a set of cell strings, return their bounding rect if (and only if)
 *  the cells fill that rect exactly. Otherwise null. */
function rectFromCells(
  cells: Set<string>,
): { rowStart: number; colStart: number; rowSpan: number; colSpan: number } | null {
  if (cells.size === 0) return null;
  let minR = Infinity, maxR = -Infinity, minC = Infinity, maxC = -Infinity;
  for (const s of cells) {
    const [r, c] = s.split(",").map(Number);
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
  }
  const rowSpan = maxR - minR + 1;
  const colSpan = maxC - minC + 1;
  if (cells.size !== rowSpan * colSpan) return null;
  return { rowStart: minR, colStart: minC, rowSpan, colSpan };
}

/** Validate that merging the given panes yields a rectangle and that those panes
 *  are the only occupants of that rectangle. Returns the merged geometry on
 *  success, or null on invalid request. */
export function planMerge(
  state: LayoutState,
  paneIds: string[],
): { rowStart: number; colStart: number; rowSpan: number; colSpan: number; survivorId: string } | null {
  if (paneIds.length < 2) return null;
  const targets = state.panes.filter((p) => paneIds.includes(p.id));
  if (targets.length !== paneIds.length) return null;
  // Collect all cells; must be disjoint (no overlaps — shouldn't happen but
  // defends against odd state).
  const cells = new Set<string>();
  for (const p of targets) {
    for (const cell of paneCells(p)) {
      if (cells.has(cell)) return null;
      cells.add(cell);
    }
  }
  const rect = rectFromCells(cells);
  if (!rect) return null;
  // Survivor = top-left pane (lowest row, then lowest col).
  const survivor = targets.reduce((tl, p) =>
    p.rowStart < tl.rowStart ||
    (p.rowStart === tl.rowStart && p.colStart < tl.colStart)
      ? p
      : tl,
  );
  return { ...rect, survivorId: survivor.id };
}

export function mergeCells(state: LayoutState, paneIds: string[]): LayoutState {
  const plan = planMerge(state, paneIds);
  if (!plan) return state;
  const consumed = new Set(paneIds.filter((id) => id !== plan.survivorId));
  return {
    ...state,
    panes: state.panes
      .filter((p) => !consumed.has(p.id))
      .map((p) =>
        p.id === plan.survivorId
          ? {
              ...p,
              rowStart: plan.rowStart,
              colStart: plan.colStart,
              rowSpan: plan.rowSpan,
              colSpan: plan.colSpan,
            }
          : p,
      ),
  };
}

export function unmergePane(state: LayoutState, paneId: string): LayoutState {
  const target = state.panes.find((p) => p.id === paneId);
  if (!target) return state;
  if (target.rowSpan === 1 && target.colSpan === 1) return state;
  // Survivor reverts to 1x1 at its top-left; new empty panes fill the freed cells.
  const survivor: PaneState = {
    ...target,
    rowSpan: 1,
    colSpan: 1,
  };
  const others = state.panes.filter((p) => p.id !== paneId);
  let nextId = state.nextPaneId;
  const freshPanes: PaneState[] = [];
  for (let r = 0; r < target.rowSpan; r++) {
    for (let c = 0; c < target.colSpan; c++) {
      if (r === 0 && c === 0) continue; // survivor occupies the top-left
      freshPanes.push(
        makePaneAt(`p${nextId++}`, target.rowStart + r, target.colStart + c),
      );
    }
  }
  return {
    ...state,
    panes: [...others, survivor, ...freshPanes],
    nextPaneId: nextId,
  };
}
