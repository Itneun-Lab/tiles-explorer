export type SplitKind = "1x2" | "2x2" | "2x4" | "3x3";

export const SPLIT_KINDS: SplitKind[] = ["1x2", "2x2", "2x4", "3x3"];

export const SPLIT_CELLS: Record<SplitKind, number> = {
  "1x2": 2,
  "2x2": 4,
  "2x4": 8,
  "3x3": 9,
};

export const SPLIT_GRID: Record<SplitKind, { cols: number; rows: number }> = {
  "1x2": { cols: 2, rows: 1 },
  "2x2": { cols: 2, rows: 2 },
  "2x4": { cols: 4, rows: 2 },
  "3x3": { cols: 3, rows: 3 },
};

export type PaneType = "empty" | "folder" | "cmd" | "view";

// 터미널 백엔드 종류(cmd/powershell/claude/codex/antigravity) — cmd-lib 정의 재사용.
export type { CliKind } from "cmd-lib/cli";
import type { CliKind } from "cmd-lib/cli";

export interface PaneState {
  id: string;          // opaque, unique within a layout; generated via nextPaneId counter
  type: PaneType;
  path: string;        // for 'folder': current path; for 'cmd': initial path; for 'empty': ''
  /** 'cmd' 패널의 터미널 백엔드. 미지정(레거시)은 "cmd"로 취급. */
  cli?: CliKind;
  previewSourceId?: string;
  previewLocked?: boolean;
  // Grid geometry (0-indexed). Default is 1x1; merged cells span more.
  rowStart: number;
  colStart: number;
  rowSpan: number;
  colSpan: number;
}

export interface LayoutState {
  version: 3;
  split: SplitKind;
  panes: PaneState[];   // length <= SPLIT_CELLS[split] (consumed cells absent)
  nextPaneId: number;   // monotonically increasing; used for fresh IDs after unmerge / type changes
}
