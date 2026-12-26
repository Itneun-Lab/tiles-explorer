import {
  useEffect,
  useRef,
  useCallback,
  forwardRef,
  useImperativeHandle,
} from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import "@xterm/xterm/css/xterm.css";
import { ProxyInput } from "../lib/ProxyInput";
import { ImeGuard } from "../lib/ImeGuard";
import { DataBuffer } from "../lib/DataBuffer";
import { WriteQueue } from "../lib/WriteQueue";
import { Csi3JStripper } from "../lib/scrollbackGuard";
import { CursorGuard } from "../lib/cursorGuard";
import { encodePasteForCodex } from "../lib/win32Input";
import { ctrlLetter } from "../lib/keyInput";
import { parseOsc52CopyPayload } from "../lib/osc52";
import { PtyResizer, initialPtySize, usableDims } from "../lib/ptyResizer";
import { leaveGpu, takeGpu, type GpuUser } from "../lib/gpuPool";
import { lastInputWasPointer, trackInputModality } from "../lib/inputModality";
import { CLI_META, type CliKind } from "../lib/resolveShell";

export interface TerminalFocusOptions {
  /** 마우스 누름이 주는 포커스면 true — Chromium 이 이를 키보드 포커스로 보고 :focus-visible 테두리를 그리지 않게
   *  focusVisible:false 를 붙인다(커밋 662471f). 키보드로 돌려주는 경우(Esc 반환 등)는 생략한다. */
  pointer?: boolean;
}

export interface TerminalRef {
  fit: () => void;
  focus: (options?: TerminalFocusOptions) => void;
  clear: () => void;
}

export interface TerminalProps {
  id: string;
  initialPath?: string;
  theme?: "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";
  onExit?: (id: string) => void;
  /** PTY 로 띄울 셸 실행 파일. 미지정 시 cmd.exe(기본). resolveShell 참고. */
  shell?: string;
  /** 셸 인자. 미지정 시 없음. */
  args?: string[];
  /** 탭의 백엔드 종류. AI CLI 면 Shift+Enter 가 줄바꿈, codex 면 스크롤백 지우기를 걸러낸다. */
  cli?: CliKind;
}

/** 라이트 계열 테마 판별. */
function isLightTheme(theme: TerminalProps["theme"]): boolean {
  return theme === "light" || theme === "githublight" || theme === "classic-light" || theme === "vscode-light";
}

const DARK_THEME = {
  background: "#0c0c0c",
  foreground: "#cccccc",
  cursor: "#aeafad",
  cursorAccent: "#0c0c0c",
  black: "#0c0c0c",
  red: "#c50f1f",
  green: "#13a10e",
  yellow: "#c19c00",
  blue: "#0037da",
  magenta: "#881798",
  cyan: "#3a96dd",
  white: "#cccccc",
  brightBlack: "#767676",
  brightRed: "#e74856",
  brightGreen: "#16c60c",
  brightYellow: "#f9f1a5",
  brightBlue: "#3b78ff",
  brightMagenta: "#b4009e",
  brightCyan: "#61d6d6",
  brightWhite: "#f2f2f2",
};

const LIGHT_THEME = {
  background: "#ffffff",
  foreground: "#1a1a1a",
  cursor: "#333333",
  cursorAccent: "#ffffff",
  black: "#1a1a1a",
  red: "#c00000",
  green: "#008000",
  yellow: "#a07000",
  blue: "#0000c0",
  magenta: "#800080",
  cyan: "#006080",
  white: "#808080",
  brightBlack: "#505050",
  brightRed: "#e03030",
  brightGreen: "#10a010",
  brightYellow: "#d0a000",
  brightBlue: "#2060e0",
  brightMagenta: "#c020c0",
  brightCyan: "#008080",
  brightWhite: "#1a1a1a",
};

function terminalTheme(theme: TerminalProps["theme"], host: HTMLElement | null) {
  const palette = isLightTheme(theme) ? LIGHT_THEME : DARK_THEME;
  if (!host) return palette;
  const css = getComputedStyle(host);
  const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return { ...palette,
    background: token('--w-field', palette.background),
    foreground: token('--w-text1', palette.foreground),
    cursor: token('--w-accent', palette.cursor),
    cursorAccent: token('--w-field', palette.cursorAccent),
    selectionBackground: token('--w-sel-bg', isLightTheme(theme) ? '#d6e5f5' : '#354657'),
  };
}

/** WebGL 컨텍스트를 잃었을 때 다시 시도하기까지의 대기와, 그 뒤 포기하는 횟수(ai-explorer-web TerminalInstance 와 같다). */
const GPU_RETRY_MS = 60_000;
const GPU_MAX_LOSSES = 3;

const TerminalComponent = forwardRef<TerminalRef, TerminalProps>(
  ({ id, initialPath, theme = "dark", onExit, shell, args, cli }, ref) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const termRef = useRef<Terminal | null>(null);
    const fitAddonRef = useRef<FitAddon | null>(null);
    const unlistenDataRef = useRef<UnlistenFn | null>(null);
    const unlistenExitRef = useRef<UnlistenFn | null>(null);
    const initializedRef = useRef(false);
    const ptyReadyRef = useRef(false);
    /** 크기 맞춤(ptyResizer.ts): 창을 끌 때 매 프레임 pty_resize 를 보내지 않도록 디바운스하고, 극소 크기는 무시하고,
     *  PTY 가 이미 아는 크기는 다시 보내지 않는다. */
    const resizerRef = useRef<PtyResizer | null>(null);
    // 한글 IME 격리(ProxyInput) + 조합 desync 복구(ImeGuard).
    const proxyInputRef = useRef<ProxyInput | null>(null);
    const imeGuardRef = useRef<ImeGuard | null>(null);
    const focusRedirectRef = useRef<{ ta: HTMLTextAreaElement | null; fn: () => void } | null>(null);

    // 호스트가 탭을 보일 때 부르는 즉시 맞춤. 디바운스 없이 바로 재되, 가려진·극소 크기는 무시한다.
    const fit = useCallback(() => {
      try { resizerRef.current?.flushNow(); } catch {}
    }, []);

    useImperativeHandle(ref, () => ({
      fit,
      // 프록시가 입력을 소유하므로 포커스도 프록시로(없으면 xterm 폴백).
      focus: (options) => {
        if (proxyInputRef.current) proxyInputRef.current.focus(options);
        else termRef.current?.focus();
      },
      clear: () => termRef.current?.clear(),
    }));

    useEffect(() => {
      if (initializedRef.current || !hostRef.current) return;
      initializedRef.current = true;

      let disposed = false;

      const term = new Terminal({
        // ai-explorer-web 과 동일한 터미널 타이포그래피 — Consolas 14px에
        // lineHeight 1.0(꽉 찬 줄간격). xterm 기본 1.2 는 행 여백이 떠서
        // TUI(claude/codex) 박스 라인이 벌어져 보인다.
        fontFamily: 'Consolas, "Courier New", monospace',
        fontSize: 14,
        lineHeight: 1.0,
        // 깜빡임 끔 — xterm 의 500ms 깜빡임 타이머가 claude/codex/agy 가
        // 스트리밍 출력 중 자체적으로 토글하는 커서와 싸운다(ai-explorer 동일).
        cursorBlink: false,
        scrollback: 5000,
        theme: terminalTheme(theme, hostRef.current),
        allowProposedApi: true,
        convertEol: true,
      });

      const fitAddon = new FitAddon();
      const linksAddon = new WebLinksAddon();
      term.loadAddon(fitAddon);
      term.loadAddon(linksAddon);
      term.open(hostRef.current);

      // 우클릭 = cmd.exe QuickEdit 관례: 선택 있으면 복사(+해제), 없으면 붙여넣기.
      // TUI(claude/codex)가 마우스 트래킹을 켜면 일반 드래그 선택이 앱으로 넘어가
      // 죽는다 — 아래 onMouseDownForSelection 이 왼쪽 드래그를 선택으로 되돌린다. 우클릭 복사/붙여넣기도 항상 가능.
      const host = hostRef.current;

      // WebGL 렌더러(ai-explorer-web f22233b). DOM 렌더러는 블록 요소·박스 그리기 글리프(█▀─│)를 글꼴로 그려 셀을
      // 꽉 채우지 못하면 이음매가 생긴다(claude 시작 로고). WebGL 은 이를 직사각형으로 그려 글꼴과 무관하다.
      // Chromium 은 한 페이지에 WebGL 컨텍스트를 16개까지만 두고 가장 오래된 것부터 뺏는다(탭이 많으면 보이는 칸일 수도).
      // 그래서 최근에 보인 MAX_GPU 개만 WebGL 을 쓰고 나머지는 DOM 으로 돌린다(gpuPool.ts) — 뺏긴 칸은 다시 보일 때 되찾는다.
      // WebGL2 없음·컨텍스트 소실(GPU 리셋)이면 DOM 렌더러로 되돌린다. 셀 너비가 달라지므로 열 수를 다시 잰다.
      // 보이는 칸에서만 만든다 — 가려진 칸은 보일 때(ResizeObserver → 크기 재기) 만든다.
      let webgl: WebglAddon | null = null;
      let gpuLosses = 0;
      let gpuRetryAt = 0;
      const dropWebgl = () => {
        const w = webgl;
        webgl = null;
        try { w?.dispose(); } catch {}
      };
      const gpuUser: GpuUser = { isShown: () => host.offsetParent !== null, dropGpu: dropWebgl };
      const ensureGpu = () => {
        if (!gpuUser.isShown()) return;
        if (webgl) { takeGpu(gpuUser); return; }
        if (gpuLosses >= GPU_MAX_LOSSES || Date.now() < gpuRetryAt) return;
        try {
          const addon = new WebglAddon();
          addon.onContextLoss(() => {
            gpuLosses++;
            gpuRetryAt = Date.now() + GPU_RETRY_MS;
            leaveGpu(gpuUser);
            dropWebgl();
            if (!disposed) resizer.schedule();
          });
          term.loadAddon(addon);
          webgl = addon;
          takeGpu(gpuUser);
        } catch {
          gpuLosses = GPU_MAX_LOSSES; // WebGL2 를 쓸 수 없다 — DOM 렌더러로 계속.
        }
      };

      // 크기 맞춤. measure 는 렌더러를 먼저 정한다 — WebGL 셀은 DOM 셀보다 조금 좁아 열 수가 달라진다.
      const resizer = new PtyResizer({
        measure: () => { ensureGpu(); return fitAddon.proposeDimensions(); },
        apply: (d) => {
          if (d.cols === term.cols && d.rows === term.rows) return;
          try { fitAddon.fit(); } catch {}
        },
        isReady: () => ptyReadyRef.current,
        send: (d) => invoke("pty_resize", { id, cols: d.cols, rows: d.rows }),
      });
      resizerRef.current = resizer;

      // OSC 52(복사) — claude/codex 가 "N자 복사됨"을 알리며 보낸다. 핸들러가 없으면 xterm 이 조용히 버려 거짓말이 된다.
      // 쓰기만 받는다: 읽기 요청(?)을 들어주면 터미널 안 어떤 프로그램이든 OS 클립보드를 읽을 수 있다(osc52.ts).
      term.parser.registerOscHandler(52, (data) => {
        const text = parseOsc52CopyPayload(data);
        if (text === null) return false;
        return navigator.clipboard.writeText(text).then(() => true, () => false);
      });

      const onCtxMenu = (ev: MouseEvent) => {
        ev.preventDefault();
        if (term.hasSelection()) copySelection();
        else void doPaste();
      };
      host.addEventListener("contextmenu", onCtxMenu);

      // TUI(claude/codex)가 마우스 트래킹을 켜면 왼쪽 드래그가 앱으로 넘어가 텍스트를
      // 선택할 수 없다. 왼쪽 버튼 누름은 항상 xterm 선택으로 보낸다 — xterm 의
      // "강제 선택"(Windows: Shift+드래그) 경로와 같다. 선택 후 Ctrl+C 로 복사.
      // 휠·오른쪽 버튼·수식키 조합은 그대로 앱에 전달된다.
      // claude 는 마우스 모드 DECSET 을 다시 그릴 때·포커스 때마다 재전송하는데, xterm 은 그때마다
      // 선택 서비스를 disable() 하면서 선택을 지운다(드래그 도중에도). 선택은 남기고 비활성만 한다.
      // xterm 내부 필드라 없으면 건너뛴다.
      try {
        const selection = (term as unknown as { _core?: { _selectionService?: { disable?: () => void; _enabled?: boolean } } })._core?._selectionService;
        if (selection && typeof selection.disable === "function") selection.disable = function () { this._enabled = false; };
      } catch {}
      let selecting = false;
      const onMouseDownForSelection = (ev: MouseEvent) => {
        if (ev.button !== 0 || ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey) return;
        if (term.modes.mouseTrackingMode === "none") return;
        const target = ev.target as Element | null;
        if (!target || !(target instanceof Element) || !target.closest(".xterm-screen")) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        // Shift 누름은 기존 선택을 "확장"하므로 새 드래그는 선택을 비우고 시작한다.
        if (ev.detail <= 1) term.clearSelection();
        target.dispatchEvent(new MouseEvent("mousedown", {
          bubbles: true, cancelable: true, composed: true, view: window, detail: ev.detail,
          screenX: ev.screenX, screenY: ev.screenY, clientX: ev.clientX, clientY: ev.clientY,
          button: 0, buttons: ev.buttons, shiftKey: true,
        }));
        // 마우스 누름이 주는 포커스 — 키보드 포커스로 오인돼 :focus-visible 테두리가 그려지지 않게.
        proxyInputRef.current?.focus({ pointer: true });
        selecting = true;
      };
      // 이동 보고(DECSET 1003, claude 가 켠다)는 xterm 이 "사용자 입력"으로 보내며 그때마다
      // 선택을 지운다. 드래그 중이거나 선택이 남아 있는 동안에는 이동을 앱에 보고하지 않고,
      // 드래그 중인 이동만 xterm 선택 처리(document 리스너)로 직접 넘긴다.
      const onMouseMoveForSelection = (ev: MouseEvent) => {
        if (term.modes.mouseTrackingMode === "none") return;
        if (!selecting && !term.hasSelection()) return;
        ev.stopImmediatePropagation();
        if (!selecting) return;
        document.dispatchEvent(new MouseEvent("mousemove", {
          bubbles: true, cancelable: true, view: window,
          screenX: ev.screenX, screenY: ev.screenY, clientX: ev.clientX, clientY: ev.clientY,
          button: 0, buttons: ev.buttons, shiftKey: true,
        }));
      };
      const onMouseUpForSelection = () => { selecting = false; };
      host.addEventListener("mousedown", onMouseDownForSelection, true);
      host.addEventListener("mousemove", onMouseMoveForSelection, true);
      window.addEventListener("mouseup", onMouseUpForSelection, true);

      // 붙여넣기(파일경로 우선 → 텍스트). term.paste 로 보내 xterm 이 CLI 의
      // 브래킷 페이스트 모드(DECSET 2004)를 인지하도록 한다 — cmd 는 미지원이라
      // 래핑 안 되고, claude/codex/agy 는 CSI 200~/201~ 로 래핑돼 "[붙여넣은
      // 텍스트]" 로 뜬다. 파일경로는 file-explorer-lib 의 get_clipboard_files 를
      // 재사용(tiles 앱에 등록됨; 미등록/파일없음 이면 텍스트로 폴백).
      // codex 탭은 term.paste 로 보내지 않는다(ai-explorer-web 46e2520): Windows 의 codex 는 ConPTY 를 거치며
      // 브래킷 페이스트를 못 받고 입력 속도로 붙여넣기를 짐작한다. 짐작이 빗나가면 줄바꿈(CR)이 Enter 로
      // 처리돼 앞부분이 전송되고 나머지는 다음 메시지가 되며, 키보드에 없는 기호(─│●→)는 일반 텍스트로
      // 보내면 사라진다. 줄바꿈은 Ctrl+J 키 이벤트로, 그 기호는 vk 0 키 이벤트로 보낸다(win32Input.ts).
      const pasteText = (text: string) => {
        if (cli !== "codex") { term.paste(text); return; }
        const data = encodePasteForCodex(text);
        if (!data) return;
        try { term.scrollToBottom(); } catch {}
        writeToPty(data);
      };
      const doPaste = async () => {
        try {
          const paths = await invoke<string[]>("get_clipboard_files");
          if (paths && paths.length > 0) {
            pasteText(paths.map((p) => `"${p}"`).join(" "));
            return;
          }
        } catch {
          // 명령 미등록(cmd-lib 단독 실행) → 아래 텍스트 붙여넣기로.
        }
        try {
          const text = await navigator.clipboard.readText();
          if (text) pasteText(text);
        } catch {}
      };
      const copySelection = () => {
        if (term.hasSelection()) {
          navigator.clipboard.writeText(term.getSelection()).catch(() => {});
          term.clearSelection();
        }
      };

      // 클립보드 단축키 — 포커스가 xterm textarea 에 있을 때의 폴백(평소엔 아래
      // 프록시가 처리). IME 켜짐 시 ev.key 가 조합문자일 수 있어 ev.code 로도 매칭.
      // Ctrl+V / Ctrl+Shift+V / Shift+Insert → 붙여넣기.
      // Ctrl+C: 선택 있으면 복사(해제 후 다음 Ctrl+C 는 인터럽트), 없으면 ^C 전달.
      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== "keydown") return true;
        if (ev.shiftKey && ev.key === "Insert") { ev.preventDefault(); void doPaste(); return false; }
        if (!ev.ctrlKey || ev.altKey || ev.metaKey) return true;
        // ev.key 가 라틴 글자면 그것이 답, 한글 IME 로 조합문자일 때만 물리 키 위치(ev.code)로 복구
        // (Dvorak 등에서 물리 C 자리의 다른 글자를 Ctrl+C 로 잡지 않게 — ai-explorer-web d1c03a7).
        const letter = ctrlLetter(ev);
        const isC = letter === "c";
        const isV = letter === "v";
        if (isV) { ev.preventDefault(); void doPaste(); return false; }
        if (isC && (ev.shiftKey || term.hasSelection())) { copySelection(); return false; }
        return true;
      });

      // Wait for layout pass before fitting. PTY 가 아직 없으면 xterm 만 로컬로 맞춘다(pty_create 직전에 한 번 더 동기로 잰다).
      requestAnimationFrame(() => {
        if (!disposed) resizer.flushNow();
      });

      termRef.current = term;
      fitAddonRef.current = fitAddon;

      // Wire input → PTY (queue until PTY ready). 프록시·onData·특수키 모두 이 경로.
      const pendingInput: string[] = [];
      // The tab's input queue refuses a whole write while too much earlier input is still waiting
      // for the program to read it (cmd-lib INPUT_BACKLOG_ERROR). Say so instead of losing it silently.
      let backlogNoticeAt = 0;
      const reportWriteError = (err: unknown) => {
        if (!String(err).startsWith("input-backlog")) return;
        if (Date.now() - backlogNoticeAt < 3000) return;
        backlogNoticeAt = Date.now();
        term.write("\r\n\x1b[33m[입력 보내지 않음] 프로그램이 앞선 입력을 아직 읽지 않고 있어서 이번 입력은 보내지 않았어요.\x1b[0m\r\n");
      };
      const writeToPty = (data: string) => {
        if (!ptyReadyRef.current) { pendingInput.push(data); return; }
        invoke("pty_write", { id, data }).catch(reportWriteError);
      };
      // xterm 자체 onData 는 term.paste() 등 프로그램적 입력용. 타이핑은 프록시가
      // 소유(포커스가 프록시에 있어 xterm textarea 로는 안 들어옴 → 이중 전송 없음).
      term.onData((data) => writeToPty(data));

      // 한글 IME 격리: 별도 프록시 textarea 로 조합을 격리하고 완료분만 PTY 로
      // 보낸다(자모 누출 방지). ImeGuard 는 조합 desync 안전망(xterm textarea).
      const imeGuard = new ImeGuard(term);
      imeGuard.attach();
      imeGuardRef.current = imeGuard;
      const proxy = new ProxyInput({
        sendToPty: writeToPty,
        paste: () => { void doPaste(); },
        copySelection,
        hasSelection: () => term.hasSelection(),
        scrollToBottom: () => { try { term.scrollToBottom(); } catch {} },
        aiCli: cli ? CLI_META[cli].ai : false,
      });
      proxy.attach(hostRef.current!);
      proxyInputRef.current = proxy;
      // xterm 이 클릭·내부 동작으로 자기 textarea 에 포커스를 주면 프록시로 되돌려
      // 다음 키 입력이 조합 격리 경로를 타게 한다.
      const helperTa = term.textarea;
      // 포인터가 시작한 포커스일 때만 focusVisible:false — Tab 으로 터미널에 들어온 키보드 사용자의 포커스 표시는 남긴다.
      // 직전 입력이 포인터였는지는 포커스 이벤트 시점에 읽는다(rAF 안에서는 그새 키가 눌렸을 수 있다).
      trackInputModality();
      const focusRedirect = () => {
        const pointer = lastInputWasPointer();
        requestAnimationFrame(() => proxy.focus({ pointer }));
      };
      helperTa?.addEventListener("focus", focusRedirect);
      focusRedirectRef.current = { ta: helperTa ?? null, fn: focusRedirect };
      proxy.focus();

      // PTY 출력 → xterm: DataBuffer 가 프레임당 하나로 합치고, WriteQueue 가 ~64KB 조각으로 나눠 xterm 이 앞 조각을
      // 처리했다고 알려 올 때(write 콜백)에만 다음 조각을 보낸다(DataBuffer·WriteQueue doc 참고).
      const writeQueue = new WriteQueue({
        write: (chunk, done) => {
          if (disposed) return;
          // 조합 중 PTY 출력이 오면 desync 검사(IME 안전망).
          imeGuardRef.current?.onPtyOutput();
          term.write(chunk, done);
        },
        isHidden: () => document.visibilityState !== "visible",
      });
      const onVisibility = () => writeQueue.drainHidden();
      document.addEventListener("visibilitychange", onVisibility);
      const dataBuffer = new DataBuffer((chunk) => {
        if (disposed) return;
        writeQueue.enqueue(chunk);
      });
      // PTY 출력 필터(ai-explorer 이식). 순서: 스크롤백 지우기 제거(codex 만) → 커서 보류 → 배칭.
      //  - codex 는 이전 대화를 줄일 때 ESC[3J 로 스크롤백을 통째로 지워 스크롤이 맨 위로 튀고
      //    지난 출력이 사라졌다(scrollbackGuard.ts).
      //  - TUI 가 다시 그리는 동안 커서가 엉뚱한 칸에 잠깐씩 보이던 떨림, 그리고 codex·agy 가
      //    매 프레임 깜빡임을 다시 켜던 것(cursorGuard.ts). 보류된 커서 표시는 배칭 큐로 들어가
      //    그사이 도착한 글자 뒤에 쓰인다.
      const scrollbackGuard = cli === "codex" ? new Csi3JStripper() : null;
      const cursorGuard = new CursorGuard({
        blinkAllowed: () => false,
        // claude 탭은 커서 표시 보류를 끈다 — 스피너 프레임이 입력창 자리에서 끝나는데 보류가 커서를 40ms 씩 꺼 깜빡였다(5cd801d).
        holdShow: cli !== "claude",
        emit: (tail) => { if (!disposed) dataBuffer.push(tail); },
      });
      const pushOutput = (data: string) => {
        const out = cursorGuard.push(scrollbackGuard ? scrollbackGuard.push(data) : data);
        if (out) dataBuffer.push(out);
      };

      // Setup listeners FIRST, then create PTY (cancellation-safe)
      const setup = async () => {
        try {
          const unlistenData = await listen<string>(
            `pty-data-${id}`,
            (ev) => {
              if (!disposed) pushOutput(ev.payload);
            }
          );
          if (disposed) { unlistenData(); return; }
          unlistenDataRef.current = unlistenData;

          const unlistenExit = await listen<number>(
            `pty-exit-${id}`,
            () => {
              if (!disposed) {
                // 앞서 온 출력 뒤에 오도록 같은 길(배칭·쓰기 큐)로 보낸다. 보류 중인 커서 표시가 있으면 먼저 내보낸다.
                dataBuffer.push(cursorGuard.flush() + "\r\n\x1b[90m[프로세스가 종료되었습니다]\x1b[0m\r\n");
                onExit?.(id);
              }
            }
          );
          if (disposed) { unlistenExit(); return; }
          unlistenExitRef.current = unlistenExit;

          // 처음 크기: 맞춤이 rAF 안이라 아직 안 돌았으면 PTY 가 80×24 로 먼저 만들어져 TUI 가 그 폭으로 한 번 그린다
          // (ai-explorer-web aa76b4f). 렌더러를 먼저 정하고(WebGL 셀이 더 좁다) 지금 칸 크기를 동기로 재 맞춘 뒤 만든다.
          // 가려진 칸·극소 크기는 쓰지 않고 xterm 현재값(없으면 80×24)으로.
          ensureGpu();
          const proposed = usableDims(fitAddon.proposeDimensions());
          if (proposed && (proposed.cols !== term.cols || proposed.rows !== term.rows)) {
            try { fitAddon.fit(); } catch {}
          }
          const size = initialPtySize(proposed, { cols: term.cols, rows: term.rows });
          resizer.markSent(size);

          // Now safe to spawn PTY — listener will catch initial output
          await invoke("pty_create", {
            id,
            initialPath: initialPath ?? null,
            cols: size.cols,
            rows: size.rows,
            shell: shell ?? null,
            args: args ?? null,
          });

          // If we got canceled while pty_create was in flight, kill the orphan
          if (disposed) {
            invoke("pty_kill", { id }).catch(() => {});
            return;
          }

          ptyReadyRef.current = true;
          // A fit that ran while pty_create was in flight (or while the tab was hidden)
          // couldn't reach the PTY; sync once so ConPTY wraps at the width xterm draws.
          fit();

          // Flush queued input
          for (const data of pendingInput) {
            invoke("pty_write", { id, data }).catch(reportWriteError);
          }
          pendingInput.length = 0;
        } catch (err) {
          if (disposed) return;
          const msg = String(err);
          const isSpawnFail = /^spawn .+ failed/.test(msg);
          // Two-line friendly error. Spawn failures get a second hint line
          // pointing at cmd.exe availability since that's the dominant root
          // cause (PATH stripped, Windows feature removed, sandbox blocking).
          term.write(`\x1b[31m터미널 시작 실패\x1b[0m  ${msg}\r\n`);
          if (isSpawnFail) {
            term.write(`\x1b[90m  실행 파일이 시스템 경로(PATH)에 있는지 확인하세요. 탭을 닫고 다시 시도할 수 있습니다.\x1b[0m\r\n`);
          } else {
            term.write(`\x1b[90m  탭을 닫고 다시 시도해주세요.\x1b[0m\r\n`);
          }
          // Input is effectively dead — `pty_write` calls will be no-ops
          // server-side and the `pendingInput` queue won't flush because
          // ptyReadyRef stays false. Mark explicit so any future code
          // checking readiness sees the failure state.
          ptyReadyRef.current = false;
        }
      };
      setup();

      // Resize observer
      const ro = new ResizeObserver(() => resizer.schedule());
      if (hostRef.current) ro.observe(hostRef.current);

      return () => {
        disposed = true;
        ro.disconnect();
        resizer.dispose();
        resizerRef.current = null;
        cursorGuard.dispose();
        dataBuffer.dispose();
        writeQueue.dispose();
        document.removeEventListener("visibilitychange", onVisibility);
        leaveGpu(gpuUser);
        dropWebgl();
        host.removeEventListener("contextmenu", onCtxMenu);
        host.removeEventListener("mousedown", onMouseDownForSelection, true);
        host.removeEventListener("mousemove", onMouseMoveForSelection, true);
        window.removeEventListener("mouseup", onMouseUpForSelection, true);
        unlistenDataRef.current?.();
        unlistenExitRef.current?.();
        invoke("pty_kill", { id }).catch(() => {});
        const fr = focusRedirectRef.current;
        if (fr?.ta) fr.ta.removeEventListener("focus", fr.fn);
        focusRedirectRef.current = null;
        proxyInputRef.current?.detach();
        proxyInputRef.current = null;
        imeGuardRef.current?.detach();
        imeGuardRef.current = null;
        term.dispose();
        termRef.current = null;
        fitAddonRef.current = null;
        ptyReadyRef.current = false;
        initializedRef.current = false;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Theme change
    useEffect(() => {
      const term = termRef.current;
      if (!term) return;
      term.options.theme = terminalTheme(theme, hostRef.current);
    }, [theme]);

    return <div ref={hostRef} className="cm-terminal-host" />;
  }
);

TerminalComponent.displayName = "Terminal";
export default TerminalComponent;
