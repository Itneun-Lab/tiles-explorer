import {
  useState,
  useRef,
  useCallback,
  useEffect,
  type KeyboardEvent,
} from "react";
import TerminalComponent, { type TerminalRef } from "./Terminal";
import type { Theme } from "./CmdShell";
import { CLI_KINDS, CLI_META, type CliKind } from "../lib/resolveShell";
import { onEscRelease } from "../lib/escRelease";

interface TabInfo {
  id: string;
  /** 이 탭의 터미널 백엔드. 탭마다 독립적으로 고를 수 있다(패널 전체가 아니라). */
  cli: CliKind;
  path?: string;
  admin: boolean;
}

interface Props {
  initialPath?: string;
  theme: Theme;
  /** 이 패널이 처음 열릴 때(최초 자동 탭)의 기본 백엔드. */
  initialCli: CliKind;
  /** cli → 실제 실행 셸/인자. host(CmdShell) 가 yolo 등 앱 설정을 반영해 제공. */
  resolveCli: (cli: CliKind) => { shell?: string; args?: string[] };
  onActiveChange?: (id: string) => void;
  /** 활성 탭의 백엔드가 바뀔 때(탭 전환·새 탭)마다 호출 — 관리자 버튼 표시 여부 등에 사용. */
  onActiveCliChange?: (cli: CliKind) => void;
  /** true 면 탭 UI 없이 콘솔 하나만 표시(AI CLI 패널용). 탭 추가/전환 없음. */
  singleMode?: boolean;
  /** 마지막 터미널이 닫히면(탭 ×·프로세스 종료) 호출 — 호스트가 패널 자체를
   *  빈 셀로 정리할 때 사용. 미지정 시 기존처럼 "+ 새 터미널" 빈 상태 표시. */
  onAllClosed?: () => void;
}

let _tabSeq = 0;

function makeId() {
  return `tab-${++_tabSeq}-${Date.now()}`;
}

/** 탭으로 추가할 수 있는 백엔드 — 순수 셸만. AI CLI(claude/codex/antigravity)는
 *  패널 단위(탭 없는 단일 콘솔)로 열리므로 탭 목록에 섞지 않는다(섞으면 어느
 *  탭이 뭘 실행 중인지 애매해진다는 피드백 반영). */
const TAB_KINDS: CliKind[] = CLI_KINDS.filter((k) => !CLI_META[k].ai);

function menuIndex(key: string, index: number, count: number): number {
  if (key === "ArrowDown") return (index + 1) % count;
  if (key === "ArrowUp") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return -1;
}

/** "+" 버튼 옆 백엔드 선택 드롭다운 — 클릭 시 셸 목록(색 점+라벨)을 띄운다. */
function AddTabMenu({ onPick, onEscClosed }: {
  onPick: (cli: CliKind) => void;
  /** 메뉴를 Esc 로 닫고 Esc 를 뗀 뒤 호출 — 호스트가 키보드를 활성 터미널로 돌려준다(ai-explorer-web e4ae57e·d102ff0). */
  onEscClosed?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  /** 마우스 클릭으로 열었으면 true — 메뉴 항목에 스크립트로 주는 포커스를 키보드 포커스로 오인해 테두리를 그리지 않게
   *  focusVisible:false 를 붙인다(커밋 662471f). 방향키 등 키보드 조작이 있으면 곧바로 false. */
  const pointerRef = useRef(false);
  const onEscClosedRef = useRef(onEscClosed);
  onEscClosedRef.current = onEscClosed;
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const openAt = (index: number) => { setActive(index); setOpen(true); };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && wrapRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault(); e.stopPropagation();
      if (menuRef.current?.contains(document.activeElement)) {
        // 메뉴가 닫히며 포커스가 body 로 떨어지지 않게 일단 버튼에 두고, Esc 를 뗄 때 터미널로 돌려준다. 눌러 둔 채 반복되는
        // Esc 는 터미널(작업 중인 CLI 를 멈춘다)이 아니라 버튼이 받는다. 떼기 전의 클릭·창 이탈은 돌려주기를 취소한다.
        triggerRef.current?.focus();
        onEscRelease(() => onEscClosedRef.current?.());
      }
      pointerRef.current = false;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[active]?.focus(pointerRef.current ? ({ focusVisible: false } as FocusOptions) : undefined);
  }, [open, active]);

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (open || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    e.preventDefault(); e.stopPropagation();
    pointerRef.current = false;
    openAt(e.key === "ArrowUp" ? TAB_KINDS.length - 1 : 0);
  };

  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (pointerRef.current) {
      // 마우스로 연 메뉴의 항목은 focusVisible:false 로 포커스를 받았다. 이제 키보드를 쓰므로 표시를 되살린다 — 방향키로 항목이
      // 바뀌면 아래 effect 가 다시 포커스를 주지만, Home·ArrowUp 처럼 같은 항목에 머물면 effect 가 안 돌아 숨은 채 남는다.
      // 이미 포커스 된 요소에는 focus() 가 아무것도 안 하므로 한 번 놓았다 다시 잡는다.
      pointerRef.current = false;
      const el = itemRefs.current[active];
      if (el && document.activeElement === el) { el.blur(); el.focus(); }
    }
    if (e.key === "Tab") { setOpen(false); return; }
    const next = menuIndex(e.key, active, TAB_KINDS.length);
    if (next < 0) return;
    e.preventDefault(); e.stopPropagation();
    setActive(next);
  };

  return (
    <div className="cm-tab-add-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        className="cm-tab-add"
        title="새 탭 (백엔드 선택)"
        onClick={(e) => {
          // detail 0 = 키보드(Enter·Space)로 누른 클릭, 1 이상 = 마우스.
          pointerRef.current = e.detail > 0;
          if (open) setOpen(false); else openAt(0);
        }}
        onKeyDown={onTriggerKeyDown}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        +
      </button>
      {open && (
        <div className="cm-tab-add-menu" role="menu" ref={menuRef} onKeyDown={onMenuKeyDown}>
          {TAB_KINDS.map((k, i) => (
            <button
              key={k}
              ref={el => { itemRefs.current[i] = el; }}
              className="cm-tab-add-item"
              role="menuitem"
              tabIndex={i === active ? 0 : -1}
              onFocus={() => setActive(i)}
              onClick={() => { setOpen(false); onPick(k); }}
            >
              <span className="cm-tab-add-dot" style={{ background: CLI_META[k].color }} />
              <span>{CLI_META[k].label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function TerminalTabs({
  initialPath,
  theme,
  initialCli,
  resolveCli,
  onActiveChange,
  onActiveCliChange,
  singleMode = false,
  onAllClosed,
}: Props) {
  const [tabs, setTabs] = useState<TabInfo[]>(() => [{
    id: makeId(), cli: initialCli, path: initialPath, admin: false,
  }]);
  const [activeId, setActiveId] = useState<string>(() => tabs[0].id);
  const termRefs = useRef<Map<string, TerminalRef>>(new Map());
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  /** Esc 로 새 탭 메뉴를 닫은 뒤 키보드를 활성 탭의 터미널로(이어서 친 글이 버튼에 남아 어디에도 안 들어가지 않게). */
  const focusActiveTerminal = useCallback(() => {
    termRefs.current.get(activeIdRef.current)?.focus();
  }, []);

  useEffect(() => {
    onActiveChange?.(activeId);
  }, [activeId, onActiveChange]);

  // 마지막 터미널이 닫히면 호스트에 알림(패널을 빈 셀로 전환하는 용도).
  // 최초 마운트 직후(첫 탭이 생기기 전)의 빈 상태에서는 발화하지 않도록
  // hadTabs 로 가드. 콜백 identity 변화에 흔들리지 않게 ref 로 최신값 유지.
  const onAllClosedRef = useRef(onAllClosed);
  onAllClosedRef.current = onAllClosed;
  const hadTabsRef = useRef(false);
  useEffect(() => {
    if (tabs.length > 0) {
      hadTabsRef.current = true;
      return;
    }
    if (hadTabsRef.current) onAllClosedRef.current?.();
  }, [tabs.length]);

  useEffect(() => {
    const active = tabs.find((t) => t.id === activeId);
    // 활성 탭이 없으면(마지막 탭 닫힘 → activeId "") initialCli 로 되돌린다 —
    // 빈 상태의 관리자 버튼 표시가 죽은 탭의 백엔드 기준으로 남지 않게.
    onActiveCliChange?.(active ? active.cli : initialCli);
    // tabs 배열 자체가 매 렌더 새 참조라 tabs 를 deps 에 넣지 않고 activeId 변화 시에만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, onActiveCliChange, initialCli]);

  const addTab = useCallback(
    (path?: string, cli: CliKind = initialCli, admin = false) => {
      const id = makeId();
      setTabs((prev) => [...prev, { id, cli, path, admin }]);
      setActiveId(id);
    },
    [initialCli]
  );

  const closeTab = useCallback(
    (id: string) => {
      setTabs((prev) => {
        const next = prev.filter((t) => t.id !== id);
        if (activeId === id) {
          // 마지막 탭이 닫히면 "" 로 리셋 — 죽은 탭 id 를 남기면 activeId 가
          // 변하지 않아 위 activeCli 동기화 효과가 실행되지 않는다.
          setActiveId(next.length > 0 ? next[next.length - 1].id : "");
        }
        return next;
      });
      termRefs.current.delete(id);
    },
    [activeId]
  );

  const handleTabKeyDown = useCallback(
    (e: KeyboardEvent, id: string) => {
      if (e.key === "Enter" || e.key === " ") {
        setActiveId(id);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        closeTab(id);
      }
    },
    [closeTab]
  );

  return (
    <>
      {/* AI CLI 패널(singleMode)은 탭바 자체를 숨기고 콘솔만 표시. */}
      {!singleMode && (
      <div className="cm-tabbar" role="tablist">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            role="tab"
            aria-selected={tab.id === activeId}
            className={[
              "cm-tab",
              tab.id === activeId ? "cm-tab-active" : "",
              tab.admin ? "cm-tab-admin" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={() => setActiveId(tab.id)}
            onKeyDown={(e) => handleTabKeyDown(e, tab.id)}
            tabIndex={0}
          >
            {tab.admin && <span className="cm-tab-admin-badge">⚡</span>}
            <span
              className="cm-tab-cli-dot"
              style={{ background: CLI_META[tab.cli].color }}
            />
            <span className="cm-tab-label">
              {tab.admin ? "관리자: CMD" : CLI_META[tab.cli].label}
            </span>
            <button
              className="cm-tab-close"
              title="닫기"
              onClick={(e) => {
                e.stopPropagation();
                closeTab(tab.id);
              }}
            >
              ×
            </button>
          </div>
        ))}
        <AddTabMenu onPick={(cli) => addTab(initialPath, cli)} onEscClosed={focusActiveTerminal} />
      </div>
      )}

      {tabs.map((tab) => {
        const { shell, args } = resolveCli(tab.cli);
        return (
          <div
            key={tab.id}
            className={[
              "cm-terminal-wrap",
              tab.admin ? "cm-admin-wrap" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            style={{ display: tab.id === activeId ? "flex" : "none", flex: 1, minHeight: 0, flexDirection: "column" }}
          >
            {tab.admin && (
              <div className="cm-admin-banner">
                <span>⚡</span>
                <span>관리자 권한으로 실행 중</span>
              </div>
            )}
            <TerminalComponent
              id={tab.id}
              initialPath={tab.path}
              theme={theme}
              shell={shell}
              args={args}
              cli={tab.cli}
              onExit={closeTab}
              ref={(r) => {
                if (r) termRefs.current.set(tab.id, r);
                else termRefs.current.delete(tab.id);
              }}
            />
          </div>
        );
      })}

      {tabs.length === 0 && (
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--cm-text-dim)",
            fontSize: 13,
          }}
        >
          <button
            onClick={() => addTab(initialPath, initialCli)}
            style={{
              background: "var(--cm-accent)",
              color: "#fff",
              border: "none",
              borderRadius: 4,
              padding: "8px 20px",
              cursor: "pointer",
              fontSize: 13,
            }}
          >
            + 새 터미널
          </button>
        </div>
      )}
    </>
  );
}
