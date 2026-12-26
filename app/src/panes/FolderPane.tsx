import { useCallback, useEffect, useRef, useState } from "react";
import { FileExplorer, runShell, pinFolder, type FileEntry, type ShellKind } from "file-explorer-lib";
import { CLI_KINDS, CLI_META, type CliKind } from "cmd-lib/cli";
import { PaneState } from "../types";
import { Theme } from "../state/theme";
import { loadFolderTreeCollapsed } from "../state/uiprefs";
import { getCliAvailability, type CliAvailability } from "../state/cliAvail";
import CliInstallModal from "../components/CliInstallModal";
import PaneMenu from "../components/PaneMenu";

interface Props {
  pane: PaneState;
  theme: Theme;
  onPathChange: (paneId: string, path: string) => void;
  /** 인타일 터미널 패널 열기 — cli 는 선택한 백엔드(cmd/powershell/claude…). */
  onOpenCmd: (paneId: string, cli: CliKind) => void;
  onReconfigure: (paneId: string) => void;
  onThemeChange: (t: Theme) => void;
  onOpenLinked: (paneId: string, kind: 'preview' | 'folder', path: string) => void;
  onPreviewSelection: (paneId: string, path: string | null) => void;
}

interface MenuAnchor {
  kind: "actions" | "run" | "cli";
  x: number;
  y: number;
}

export default function FolderPane({
  pane,
  theme,
  onPathChange,
  onOpenCmd,
  onReconfigure,
  onThemeChange,
  onOpenLinked,
  onPreviewSelection,
}: Props) {
  const [selection, setSelection] = useState<FileEntry[]>([]);
  const selectionChanged = useCallback((entries: FileEntry[]) => {
    setSelection(entries);
    onPreviewSelection(pane.id, entries.find(entry => !entry.isDir)?.path ?? null);
  }, [pane.id, onPreviewSelection]);
  const openLinked = (kind: 'preview' | 'folder') => onOpenLinked(pane.id, kind,
    kind === 'preview' ? selection.find(entry => !entry.isDir)?.path ?? '' : selection.find(entry => entry.isDir)?.path ?? pane.path);
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const actionsBtnRef = useRef<HTMLButtonElement>(null);
  const runBtnRef = useRef<HTMLButtonElement>(null);
  // AI CLI 설치 여부 — cli 드롭다운을 열 때 조회(5분 캐시)해 "(설치 필요)" 표시.
  const [avail, setAvail] = useState<CliAvailability>({});
  const [installCli, setInstallCli] = useState<CliKind | null>(null);

  useEffect(() => {
    if (menu?.kind !== "cli") return;
    let cancelled = false;
    getCliAvailability().then((a) => { if (!cancelled) setAvail(a); });
    return () => { cancelled = true; };
  }, [menu?.kind]);

  const canOpenCmd = pane.path.length > 0;
  const canRunShell = pane.path.length > 0;

  function openActionsMenu(e: React.MouseEvent) {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ kind: "actions", x: r.right, y: r.bottom + 4 });
  }
  // These buttons sit at the right end of the address row, so their menus hang from the right edge.
  function openRunMenu(e: React.MouseEvent) {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ kind: "run", x: r.right, y: r.bottom + 4 });
  }
  function openCliMenu(e: React.MouseEvent) {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ kind: "cli", x: r.right, y: r.bottom + 4 });
  }
  async function doRun(kind: ShellKind) {
    setMenu(null);
    try {
      await runShell(kind, pane.path);
    } catch (e) {
      console.error("run_shell failed:", e);
    }
  }

  // "cli" opens an in-tile cmd pane; "run" drops down to launch an external shell window.
  // Icon-only buttons at the right end of the explorer's address row.
  const explorerAddressActions = (
    <div className="folder-address-actions">
      <button
        className="fe-nav-btn pane-action-btn"
        title={canOpenCmd ? "터미널 패널 열기 (cmd·powershell·claude·codex·antigravity)" : "경로가 비어 있어요"}
        disabled={!canOpenCmd}
        aria-label="이 폴더에서 터미널 패널 열기" aria-haspopup="menu" aria-expanded={menu?.kind === "cli"}
        onClick={openCliMenu}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" strokeWidth="1.4"/><path d="m4 6 2 2-2 2m4 0h3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>
      </button>
      <button
        ref={runBtnRef}
        className="fe-nav-btn pane-action-btn"
        title={canRunShell ? "쉘 새 창으로 실행" : "경로가 비어 있어요"}
        disabled={!canRunShell}
        aria-label="이 폴더에서 외부 쉘 실행" aria-haspopup="menu" aria-expanded={menu?.kind === "run"}
        onClick={openRunMenu}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M9 2h5v5m0-5L7 9M6 3H3a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>
      </button>
    </div>
  );

  // ⋮ pane menu lives in the address bar row so it aligns with other panes'
  // top-strip controls (cmd's quickbar, view's titlebar).
  const addressBarActions = (
    <button
      ref={actionsBtnRef}
      className="fe-nav-btn pane-action-btn"
      title="패널 메뉴" aria-label="패널 메뉴" aria-haspopup="menu" aria-expanded={menu?.kind === "actions"}
      onClick={openActionsMenu}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="3.5" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="8" cy="12.5" r="1"/></svg>
    </button>
  );

  return (
    <>
      <div className="folder-pane-header">
        <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M2 6V4h6l2 2h8v11H2Z"/></svg>
        <span className="folder-pane-title" title={pane.path}>탐색기 · {pane.path.split(/[\\/]/).filter(Boolean).pop() || '내 PC'}</span>
        {addressBarActions}
      </div>
      <FileExplorer
        externalOperationUI
        onOpenLinkedRequest={openLinked}
        onSelectionChange={selectionChanged}
        key={pane.id}
        initialPath={pane.path || undefined}
        showTitleBar={false}
        theme={theme}
        initialTreeCollapsed={loadFolderTreeCollapsed()}
        onPathChange={(p) => onPathChange(pane.id, p)}
        onThemeChange={(t) => { if (t !== "dark") onThemeChange(t); }}
        addressBarActions={explorerAddressActions}
        showDisplaySettings={false}
      />
      {menu?.kind === "actions" && (
        <PaneMenu x={menu.x} y={menu.y} align="right" label="패널 메뉴" ignore=".pane-action-btn" onClose={() => setMenu(null)}>
          <button className="pane-menu-item" role="menuitem" onClick={() => { setMenu(null); openLinked('preview'); }}>선택 파일 미리보기 연결…</button>
          <button className="pane-menu-item" role="menuitem" disabled={!pane.path} onClick={() => { setMenu(null); openLinked('folder'); }}>다른 셀에서 폴더 열기…</button>
          <button className="pane-menu-item" role="menuitem" disabled={!pane.path} onClick={() => { setMenu(null); pinFolder(pane.path); }}>현재 폴더 즐겨찾기 고정</button>
          <button
            className="pane-menu-item" role="menuitem"
            onClick={() => {
              onReconfigure(pane.id);
              setMenu(null);
            }}
          >
            ✕ 닫기
          </button>
        </PaneMenu>
      )}
      {menu?.kind === "cli" && (
        <PaneMenu x={menu.x} y={menu.y} align="right" className="run-shell-menu cli-shell-menu" label="터미널 패널 열기" ignore=".pane-action-btn" onClose={() => setMenu(null)}>
          {CLI_KINDS.map((k) => (
            <button
              key={k}
              className={`pane-menu-item${avail[k] === false ? " cli-item-missing" : ""}`}
              role="menuitem"
              onClick={() => {
                setMenu(null);
                // 미설치 확정이면 패널 대신 설치 안내(감지 불가는 그대로 연다).
                if (avail[k] === false) {
                  setInstallCli(k);
                  return;
                }
                onOpenCmd(pane.id, k);
              }}
            >
              <span
                style={{
                  display: "inline-block",
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: CLI_META[k].color,
                  marginRight: 8,
                  flexShrink: 0,
                }}
              />
              <span style={{ fontFamily: 'ui-monospace, "Cascadia Code", "Consolas", monospace' }}>
                {CLI_META[k].label}
              </span>
              {avail[k] === false && <span className="cli-missing-tag">설치 필요</span>}
            </button>
          ))}
        </PaneMenu>
      )}
      {menu?.kind === "run" && (
        <PaneMenu x={menu.x} y={menu.y} align="right" className="run-shell-menu" label="외부 쉘 실행" ignore=".pane-action-btn" onClose={() => setMenu(null)}>
          <button className="pane-menu-item" role="menuitem" onClick={() => doRun("cmd")}>
            <span style={{ fontFamily: 'ui-monospace, "Cascadia Code", "Consolas", monospace' }}>cmd</span>
          </button>
          <button className="pane-menu-item" role="menuitem" onClick={() => doRun("cmd-admin")}>
            <span style={{ fontFamily: 'ui-monospace, "Cascadia Code", "Consolas", monospace' }}>cmd (admin)</span>
          </button>
          <button className="pane-menu-item" role="menuitem" onClick={() => doRun("powershell")}>
            <span style={{ fontFamily: 'ui-monospace, "Cascadia Code", "Consolas", monospace' }}>powershell</span>
          </button>
          <button className="pane-menu-item" role="menuitem" onClick={() => doRun("powershell-admin")}>
            <span style={{ fontFamily: 'ui-monospace, "Cascadia Code", "Consolas", monospace' }}>powershell (admin)</span>
          </button>
        </PaneMenu>
      )}
      {installCli && (
        <CliInstallModal
          cli={installCli}
          onClose={() => setInstallCli(null)}
          onInstalled={() => {
            const c = installCli;
            setInstallCli(null);
            if (c) onOpenCmd(pane.id, c);
          }}
        />
      )}
    </>
  );
}
