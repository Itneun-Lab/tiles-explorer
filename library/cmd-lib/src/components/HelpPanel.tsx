import CommandHelp from "./CommandHelp";

export interface HelpPanelProps {
  open: boolean;
  onClose: () => void;
  onRun?: (cmd: string) => void;
  width?: number;
}

/** cmd-lib 독립 실행 시 쓰이는 도킹/플로팅 도움말 패널 — 헤더(닫기) + 내용.
 *  실제 검색/탭/카드 렌더는 재사용 컴포넌트 CommandHelp 가 담당한다. */
export default function HelpPanel({ open, onClose, onRun, width = 440 }: HelpPanelProps) {
  if (!open) return null;
  return (
    <aside className="cm-help-panel" style={{ width }}>
      <div className="cm-help-header">
        <div className="cm-help-title">📖 명령어 도움말</div>
        <button className="cm-help-close" title="닫기 (Esc)" onClick={onClose}>×</button>
      </div>
      <CommandHelp onRun={onRun} autoFocus />
    </aside>
  );
}
