import { CSSProperties, KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
// 주의: "cmd-lib" 루트가 아니라 "/cli" 서브패스로 — 루트 value-import 는
// CmdShell→xterm(~282KB) 체인을 초기 번들로 끌어와 CmdPane lazy 분리를 무력화한다.
import { CLI_KINDS, CLI_META, type CliKind } from "cmd-lib/cli";
import { PaneType } from "../types";
import AppIcon from "./AppIcon";
import { usePopup } from "./usePopup";
import { fixedCoord } from "../state/uiprefs";

interface Props {
  /** cli 는 type === "cmd" 일 때만 의미. 미지정이면 기본 cmd. */
  onPick: (type: Exclude<PaneType, "empty">, cli?: CliKind) => void;
}

const CLI_ITEMS = CLI_KINDS.filter(k => !CLI_META[k].ai);

function menuIndex(key: string, index: number, count: number): number {
  if (key === "ArrowDown") return (index + 1) % count;
  if (key === "ArrowUp") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return -1;
}

export default function EmptyChooser({ onPick }: Props) {
  const [cliMenuOpen, setCliMenuOpen] = useState(false);
  const [cliActive, setCliActive] = useState(0);
  const cliWrapRef = useRef<HTMLDivElement>(null);
  const cliTriggerRef = useRef<HTMLButtonElement>(null);
  const cliItemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const openCliMenu = (index: number) => { setCliActive(index); setCliMenuOpen(true); };
  // 드롭다운은 fixed 로 띄운다 — absolute 는 .pane-cell overflow:hidden 에 잘려
  // 낮은 분할 셀에서 항목이 안 보이지 않도록 한다. 아래 공간이
  // 부족하면 위로 뒤집고, .app-shell zoom 이중 배율은 fixedCoord 로 상쇄.
  const cliMenuRef = useRef<HTMLDivElement>(null);
  const [cliMenuStyle, setCliMenuStyle] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!cliMenuOpen) { setCliMenuStyle(null); return; }
    const wrap = cliWrapRef.current;
    const menu = cliMenuRef.current;
    if (!wrap || !menu) return;
    const wr = wrap.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    const margin = 6;
    let x = wr.left + wr.width / 2 - mr.width / 2;
    x = Math.max(margin, Math.min(x, window.innerWidth - mr.width - margin));
    let y = wr.bottom + 6;
    if (y + mr.height > window.innerHeight - margin) y = Math.max(margin, wr.top - 6 - mr.height);
    setCliMenuStyle({ position: "fixed", left: fixedCoord(x), top: fixedCoord(y), transform: "none" });
  }, [cliMenuOpen]);
  // 바깥 클릭 / Esc / 창 blur 로 드롭다운 닫기 — Esc 는 이 메뉴만 닫고 아래 패널로 새지 않는다.
  usePopup({ open: cliMenuOpen, onClose: () => setCliMenuOpen(false), ref: cliMenuRef, outside: true, blur: true, ignore: ".empty-pill-cli-wrap", focus: false });

  // Focus waits for the measured style: a visibility:hidden item can't take focus.
  useEffect(() => {
    if (cliMenuOpen && cliMenuStyle) cliItemRefs.current[cliActive]?.focus();
  }, [cliMenuOpen, cliMenuStyle, cliActive]);

  const pickCli = (cli: CliKind) => {
    setCliMenuOpen(false);
    onPick("cmd", cli);
  };

  const onCliTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (cliMenuOpen || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    e.preventDefault(); e.stopPropagation();
    openCliMenu(e.key === "ArrowUp" ? CLI_ITEMS.length - 1 : 0);
  };

  const onCliMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Tab") { setCliMenuOpen(false); return; }
    const next = menuIndex(e.key, cliActive, CLI_ITEMS.length);
    if (next < 0) return;
    e.preventDefault(); e.stopPropagation();
    setCliActive(next);
  };

  // 패널을 닫으면 그 자리는 이 선택기로 바뀌는데, 닫힌 패널이 갖고 있던 포커스는
  // <body> 로 떨어져 키보드가 죽는다. 포커스가 실제로 붕 뜬 경우에만(=body)
  // 이 선택기가 받아 준다 — 다른 패널에서 작업 중이면 빼앗지 않는다.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        rootRef.current?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(id);
  }, []);

  return (
    <div className="empty-chooser" ref={rootRef} tabIndex={-1} style={{ outline: "none" }}>
      <p className="empty-chooser-hint">이 패널에서 사용할 도구를 선택하세요</p>
      <div className="empty-chooser-pills">
        <button className="empty-pill" onClick={() => onPick("folder")}>
          <span className="icon"><AppIcon name="folder" /></span>
          <span className="name">폴더</span>
        </button>

        {/* AI tools start from FolderPane so their working directory is explicit. */}
        <div className="empty-pill-cli-wrap" ref={cliWrapRef}>
          <button
            ref={cliTriggerRef}
            className={`empty-pill ${cliMenuOpen ? "cli-open" : ""}`}
            onClick={() => cliMenuOpen ? setCliMenuOpen(false) : openCliMenu(0)}
            onKeyDown={onCliTriggerKeyDown}
            aria-haspopup="menu"
            aria-expanded={cliMenuOpen}
          >
            <span className="icon"><AppIcon name="terminal" /></span>
            <span className="name">터미널 ▾</span>
          </button>
          {cliMenuOpen && (
            <div
              className="empty-cli-menu"
              role="menu"
              ref={cliMenuRef}
              style={cliMenuStyle ?? { visibility: "hidden" }}
              onKeyDown={onCliMenuKeyDown}
            >
              {CLI_ITEMS.map((k, i) => {
                const meta = CLI_META[k];
                return (
                  <button
                    key={k}
                    ref={el => { cliItemRefs.current[i] = el; }}
                    className="empty-cli-item"
                    role="menuitem"
                    tabIndex={i === cliActive ? 0 : -1}
                    onFocus={() => setCliActive(i)}
                    onClick={() => pickCli(k)}
                  >
                    <span
                      className="empty-cli-dot"
                      style={{ background: meta.color }}
                    />
                    <span className="empty-cli-label">{meta.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button className="empty-pill" onClick={() => onPick("view")}>
          <span className="icon"><AppIcon name="viewer" /></span>
          <span className="name">뷰어</span>
        </button>
      </div>
    </div>
  );
}
