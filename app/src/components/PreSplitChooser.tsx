import { SplitKind, SPLIT_KINDS, SPLIT_GRID } from "../types";

interface Props {
  onPick: (split: SplitKind) => void;
}

export default function PreSplitChooser({ onPick }: Props) {
  return (
    <div className="pre-split-chooser">
      <div className="pre-split-title">분할을 선택하세요</div>
      <div className="pre-split-sub">
        탭에 표시할 격자 형태입니다. 나중에 변경할 수 있어요.
      </div>
      <div className="pre-split-grid">
        {SPLIT_KINDS.map((k) => {
          const { cols, rows } = SPLIT_GRID[k];
          const cells = cols * rows;
          return (
            <button
              key={k}
              className="pre-split-card"
              onClick={() => onPick(k)}
            >
              <div
                className="pre-split-mini"
                style={{
                  gridTemplateColumns: `repeat(${cols}, 1fr)`,
                  gridTemplateRows: `repeat(${rows}, 1fr)`,
                }}
              >
                {Array.from({ length: cells }, (_, i) => (
                  <div key={i} className="pre-split-mini-cell" />
                ))}
              </div>
              <span className="pre-split-label">{k}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
