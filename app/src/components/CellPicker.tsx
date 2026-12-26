import { CSSProperties, useRef } from "react";
import { withParticle } from "../state/koreanParticle";
import { paneIsBlank } from "../state/panelLinks";
import { usePopup } from "./usePopup";
import { LayoutState, PaneState, SPLIT_GRID } from "../types";

interface Props {
  layout: LayoutState;
  sourcePaneId: string;
  /** 열려는 터미널 백엔드 표시명(예: "Claude"). 미지정 시 "cmd". */
  cliLabel?: string;
  onPick: (targetPaneId: string) => void;
  onCancel: () => void;
}

function describe(pane: PaneState, label: string): string {
  if (pane.type === "empty") return `빈 셀 · 이 자리에 새 ${label}`;
  if (paneIsBlank(pane)) return `빈 뷰어 · 이 자리에 새 ${label}`;
  if (pane.type === "folder") return `폴더 패널 교체 (${pane.path || "내 PC"} → ${label})`;
  return `기존 ${{empty:'빈',folder:'폴더',cmd:'터미널',view:'뷰어',help:'도움말'}[pane.type]} 패널 교체 → 새 ${label}`;
}

function cellStyle(pane: PaneState): CSSProperties {
  return {
    gridRow: `${pane.rowStart + 1} / span ${pane.rowSpan}`,
    gridColumn: `${pane.colStart + 1} / span ${pane.colSpan}`,
  };
}

export default function CellPicker({
  layout,
  sourcePaneId,
  cliLabel,
  onPick,
  onCancel,
}: Props) {
  const label = cliLabel ?? "cmd";
  const rootRef = useRef<HTMLDivElement>(null);
  // Esc cancels the picker unless a confirm opened from it ("close the occupied cell?") is on top:
  // the shared stack gives that confirm the Escape, leaving the picker open. Focus starts on a cell
  // and returns to where it came from.
  const popup = usePopup({ onClose: onCancel, ref: rootRef, focus: ".picker-cell:not(:disabled)" });

  const { cols, rows } = SPLIT_GRID[layout.split];
  const gridStyle: CSSProperties = {
    gridTemplateColumns: `repeat(${cols}, 1fr)`,
    gridTemplateRows: `repeat(${rows}, 1fr)`,
  };

  return (
    <div
      ref={rootRef}
      className="cell-picker"
      role="dialog"
      aria-label={`${label} 열 위치 선택`}
      onKeyDown={popup.onKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="cell-picker-header">
        어디에 {withParticle(label, "을/를")} 열까요?
        <button className="cp-close" onClick={onCancel} aria-label="셀 선택 취소">✕</button>
      </div>
      <div className="cell-picker-grid" style={gridStyle}>
        {layout.panes.map((pane) => {
          const isSource = pane.id === sourcePaneId;
          return (
            <button
              key={pane.id}
              className={`picker-cell ${isSource ? "source" : ""}`}
              style={cellStyle(pane)}
              disabled={isSource}
              onClick={() => !isSource && onPick(pane.id)}
            >
              <div className="pidbig">{pane.rowStart + 1}행 {pane.colStart + 1}열</div>
              <div className="picker-desc">
                {isSource ? '현재 폴더 패널' : describe(pane, label)}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
