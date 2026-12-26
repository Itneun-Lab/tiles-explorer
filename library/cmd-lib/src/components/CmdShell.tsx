import { useState, useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import TerminalTabs from "./TerminalTabs";
import HelpPanel from "./HelpPanel";
import { resolveShell, CLI_META, type CliKind } from "../lib/resolveShell";

export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

export interface CmdShellProps {
  initialPath?: string;
  theme?: Theme;
  onThemeChange?: (t: Theme) => void;
  defaultHelpOpen?: boolean;
  /** Host-provided nodes rendered at the right edge of the quickbar (between
   *  the theme toggle and the right edge). Use for app-specific actions like
   *  a close / reconfigure button. */
  hostActions?: React.ReactNode;
  /** Suppress the built-in 도움말 button, popup, and F1 shortcut. Host apps
   *  (e.g. tiles-explorer) that provide a single app-level help entry set this
   *  so each docked terminal doesn't show its own duplicate help button. */
  hideHelp?: boolean;
  /** Display one console with its title, without the internal terminal tab bar. */
  singleMode?: boolean;
  /** 이 패널이 처음 열릴 때(최초 자동 탭)의 백엔드. 미지정 시 "cmd". 이후 탭은
   *  탭바의 "+" 드롭다운으로 독립적으로 고를 수 있다. */
  initialCli?: CliKind;
  /** cli → 실제 실행 셸/인자. host(app) 가 yolo 등 자체 설정을 반영해 제공.
   *  미지정 시 cmd-lib 자체 resolveShell(yolo/resume 없이)로 폴백(단독 실행용). */
  resolveCli?: (cli: CliKind) => { shell?: string; args?: string[] };
  /** 마지막 터미널이 닫히면(탭 ×·exit) 호출 — 호스트가 패널을 빈 셀로 정리. */
  onAllClosed?: () => void;
}

function readHelpOpen(fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem("cm-help-open");
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {}
  return fallback;
}

export default function CmdShell({
  initialPath,
  theme: themeProp,
  defaultHelpOpen = false,
  hostActions,
  hideHelp = false,
  singleMode,
  initialCli = "cmd",
  resolveCli = (cli) => resolveShell({ kind: cli }),
  onAllClosed,
}: CmdShellProps) {
  // Theme is fully host-controlled now — no localStorage persistence, no
  // in-lib picker. Standalone consumers can still pass a prop.
  const theme: Theme = themeProp ?? "dark";
  const [helpOpen, setHelpOpen] = useState<boolean>(() => readHelpOpen(defaultHelpOpen));
  const [activeTabId, setActiveTabId] = useState<string>("");
  // 활성 탭의 백엔드 — AI 툴(claude/codex/antigravity)일 땐 관리자 실행이 의미 없어
  // 관리자 버튼을 숨긴다(일반 cmd/powershell 탭에서만 노출).
  const [activeCli, setActiveCli] = useState<CliKind>(initialCli);
  const showAdminButton = !CLI_META[activeCli]?.ai;
  // AI CLI 패널은 탭 UI 없이 콘솔 하나만 — 탭마다 다른 도구가 섞여 어느 탭이
  // 뭘 실행 중인지 애매해지는 문제 제거. 셸(cmd/powershell) 패널만 탭 유지.
  const singleConsole = singleMode ?? !!CLI_META[initialCli]?.ai;

  const toggleHelp = useCallback(() => {
    setHelpOpen((prev) => {
      const next = !prev;
      try { localStorage.setItem("cm-help-open", next ? "1" : "0"); } catch {}
      return next;
    });
  }, []);

  const adminPending = useRef(false);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState('');
  const openAdmin = useCallback(async () => {
    if (adminPending.current) return;
    adminPending.current = true; setAdminBusy(true); setAdminError('');
    try {
      await invoke("open_admin_terminal", { initialPath: initialPath ?? null, shellKind: activeCli });
    } catch (error) { setAdminError(String(error)); }
    finally { adminPending.current = false; setAdminBusy(false); }
  }, [initialPath, activeCli]);

  const runInActiveTerminal = useCallback(
    (cmd: string) => {
      if (!activeTabId) return;
      const data = cmd.endsWith("\n") || cmd.endsWith("\r") ? cmd : cmd + "\r";
      invoke("pty_write", { id: activeTabId, data }).catch(console.error);
    },
    [activeTabId]
  );

  useEffect(() => {
    if (hideHelp) return; // 호스트가 도움말을 앱 레벨에서 제공 — 자체 F1 비활성
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F1" || (e.key === "/" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        toggleHelp();
      } else if (e.key === "Escape" && helpOpen) {
        // 도움말이 가장 위 팝업 — Esc 가 터미널(셸)로 전달되지 않게 막는다.
        e.preventDefault();
        e.stopPropagation();
        setHelpOpen(false);
        try { localStorage.setItem("cm-help-open", "0"); } catch {}
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [toggleHelp, helpOpen, hideHelp]);

  return (
    <div
      className="cm-shell"
      data-theme={theme}
      style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}
    >
      {/* Quick toolbar — 도움말은 우측 상단 버튼 하나로 통합(팝업 토글) */}
      <div className="cm-quickbar">
        {/* 실행 중인 백엔드 표시 — AI 패널은 탭바가 없어 상단이 비어 있었고,
            셸 패널은 활성 탭의 백엔드를 따라간다(색 점 + 이름). */}
        <span className="cm-qb-title" title={`실행 중: ${CLI_META[activeCli].label}`}>
          <span
            className="cm-qb-title-dot"
            style={{ background: CLI_META[activeCli].color }}
          />
          {CLI_META[activeCli].label}
        </span>
        {showAdminButton && (
          <button
            title="관리자 권한으로 새 창 열기"
            onClick={openAdmin}
            className="cm-qb-btn cm-qb-admin"
            disabled={adminBusy}
          >
            <span>⚡</span>
            관리자 권한
          </button>
        )}

        <span style={{ flex: 1 }} />

        {!hideHelp && (
          <button
            title="명령어 도움말 (F1)"
            onClick={toggleHelp}
            className={`cm-qb-btn${helpOpen ? " cm-qb-active" : ""}`}
          >
            <span>📖</span>
            도움말
          </button>
        )}

        {hostActions && <div className="cm-qb-host-actions">{hostActions}</div>}
      </div>

      {adminError && <div role="alert" style={{color:'var(--w-danger, #dc2626)',padding:'6px 10px',fontSize:12}}>{adminError}</div>}
      <div className="cm-shell-body">
        <div className="cm-shell-main">
          <TerminalTabs
            initialPath={initialPath}
            theme={theme}
            initialCli={initialCli}
            resolveCli={resolveCli}
            onActiveChange={setActiveTabId}
            onActiveCliChange={setActiveCli}
            singleMode={singleConsole}
            onAllClosed={onAllClosed}
          />
        </div>

        {!hideHelp && (
          <HelpPanel
            open={helpOpen}
            onClose={() => {
              setHelpOpen(false);
              try { localStorage.setItem("cm-help-open", "0"); } catch {}
            }}
            onRun={activeTabId ? runInActiveTerminal : undefined}
          />
        )}
      </div>
    </div>
  );
}
