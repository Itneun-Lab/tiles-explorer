import { useCallback, useState } from "react";
import PaneMenu from "../components/PaneMenu";
import { CmdShell } from "cmd-lib";
import { resolveShell, CLI_META, type CliKind } from "cmd-lib/cli";
// cmd-lib CSS 를 이 (lazy) 모듈에서 import → 터미널 패널 청크에 동승, 초기 번들서 제외.
import "cmd-lib/styles.css";
import { PaneState } from "../types";
import { Theme } from "../state/theme";
import { loadYolo } from "../state/cliprefs";
import { useConfirm } from "../components/useConfirm";

interface Props {
  pane: PaneState;
  theme: Theme;
  onThemeChange: (t: Theme) => void;
  onReconfigure: (paneId: string) => void;
}

export default function CmdPane({ pane, theme, onThemeChange, onReconfigure }: Props) {
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const { confirm, confirmation } = useConfirm(theme);

  // 패널마다 콘솔 하나를 표시하며, 실행 옵션은 앱 설정을 따른다.
  const [unrestricted] = useState(() => loadYolo());
  const initialCli: CliKind = pane.cli ?? "cmd";
  const resolveCli = useCallback(
    (cli: CliKind) => resolveShell({ kind: cli, yolo: unrestricted, resume: true }),
    [unrestricted],
  );

  // 패널 안의 마지막 터미널이 닫히면(탭 ×·exit) 패널을 빈 셀로 되돌린다 —
  // 안 그러면 "닫힌 것처럼 보이는데 레이아웃상은 cmd 패널"로 남아, 그 셀에
  // 다른 CLI 를 열 때 닫기 확인이 떴다(agy 닫고 codex 열 때 확인창 버그).
  // 프로세스가 이미 끝난 뒤라 여기서는 확인 없이 정리한다.
  const handleAllClosed = useCallback(
    () => onReconfigure(pane.id),
    [onReconfigure, pane.id],
  );

  const hostActions = (
    <>
    {unrestricted && CLI_META[initialCli].ai && <span style={{color:'var(--w-danger)',fontSize:11}} title="이 패널에서는 AI CLI 권한 확인을 생략합니다.">권한 자동 승인</span>}
    <button
      className="cm-qb-btn cm-qb-subtle cmd-host-action-dots"
      title="패널 메뉴" aria-label="패널 메뉴" aria-haspopup="menu" aria-expanded={menuAnchor !== null}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setMenuAnchor({ x: r.right, y: r.bottom + 4 });
      }}
    >
      <span style={{ fontFamily: 'ui-monospace, "Cascadia Code", "Consolas", monospace', fontSize: 14, lineHeight: 1 }}>⋮</span>
    </button>
    </>
  );

  return (
    <>
      <CmdShell
        key={pane.id}
        initialPath={pane.path || undefined}
        theme={theme}
        onThemeChange={(t) => { if (t !== "dark") onThemeChange(t); }}
        hostActions={hostActions}
        hideHelp
        singleMode
        initialCli={initialCli}
        resolveCli={resolveCli}
        onAllClosed={handleAllClosed}
      />
      {menuAnchor && (
        <PaneMenu x={menuAnchor.x} y={menuAnchor.y} align="right" label="패널 메뉴" ignore=".cmd-host-action-dots" onClose={() => setMenuAnchor(null)}>
          <button
            className="pane-menu-item"
            role="menuitem"
            onClick={async () => {
              setMenuAnchor(null);
              // 실행 중인 터미널을 닫기 전에 확인한다.
              if (await confirm("이 패널을 닫으면 실행 중인 터미널이 종료됩니다. 닫을까요?")) {
                onReconfigure(pane.id);
              }
            }}
          >
            ✕ 닫기
          </button>
        </PaneMenu>
      )}
      {confirmation}
    </>
  );
}
