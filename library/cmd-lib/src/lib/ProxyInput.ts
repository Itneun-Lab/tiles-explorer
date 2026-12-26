/**
 * VS Code 식 IME 프록시 입력. xterm 자체 textarea 를 타이핑에서 우회하고, 별도의
 * 보이지 않는 textarea 가 키 입력을 받아 한글(및 CJK) 조합 상태를 격리한 뒤
 * compositionend 에서 조합 완료분만 PTY 로 보낸다. 부분 자모(ㄱ, ㅏ …)가 조합
 * 중에 PTY 로 새어들어가 CLI 가 에코 → 화면과 IME 상태가 어긋나는 "한글 깨짐"을
 * 막는다. (ai-explorer 이식)
 *
 * tauri-lab 적용 차이:
 *  - Ctrl+C 는 복사가 아니라 **인터럽트(^C, 0x03)** 로 PTY 에 전달(Windows cmd
 *    관례). 복사는 Ctrl+Shift+C.
 *  - 붙여넣기는 host 콜백으로 위임 → xterm `term.paste()`(브래킷 페이스트 모드
 *    인지) 및 파일경로 붙여넣기를 host 가 처리.
 *  - Ctrl 조합 키는 IME 켜짐 시 ev.key 가 조합문자가 될 수 있어 **ev.code 로도
 *    매칭**(안 그러면 Ctrl+C/V 가 안 먹힘).
 *  - 키 → PTY 규칙은 keyInput.ts(순수 함수, 시험 있음).
 *
 * 2026-11-25 ai-explorer 이식분: 조합 중 클릭 시 같은 글자 이중 입력 제거(CommitDeduper),
 * 끊긴 조합 상태 자가 복구(keydown·blur), textarea 가 칸 밖으로 1px 넘치던 위치 수정.
 */

import { CommitDeduper } from "./commitDeduper";
import { keyAction } from "./keyInput";

export interface ProxyInputCallbacks {
  /** 조합 완료분·특수키·제어문자를 PTY 로 전송. */
  sendToPty: (data: string) => void;
  /** 붙여넣기(파일경로 우선 → 텍스트). host 가 term.paste 로 처리. */
  paste: () => void;
  /** 현재 선택 영역을 클립보드로 복사. */
  copySelection: () => void;
  /** 터미널에 드래그 선택 영역이 있는지 — Ctrl+C 복사/인터럽트 분기용. */
  hasSelection: () => boolean;
  /** 입력 시 뷰포트를 맨 아래로. */
  scrollToBottom?: () => void;
  /** AI CLI 탭인지 — Shift+Enter 를 줄바꿈으로 보낸다(keyInput.ts). */
  aiCli?: boolean;
}

export class ProxyInput {
  private container: HTMLDivElement | null = null;
  private input: HTMLTextAreaElement | null = null;
  private isComposing = false;
  private readonly dedupe = new CommitDeduper();

  constructor(private readonly cb: ProxyInputCallbacks) {}

  attach(parentEl: HTMLElement): void {
    // 컨테이너는 하단 0높이 스트립(프롬프트가 보통 있는 자리). overflow:visible 로
    // IME 조합 오버레이가 터미널 영역 위로 뻗을 수 있게 한다. textarea 는
    // opacity:0 / 1×1px — 포커스만 의미 있고 렌더 글리프는 없다.
    this.container = document.createElement("div");
    this.container.className = "cm-proxy-input-container";
    this.container.style.cssText =
      "position:absolute;bottom:0;left:0;width:100%;height:0;overflow:visible;z-index:10;pointer-events:none;";

    this.input = document.createElement("textarea");
    this.input.className = "cm-proxy-input";
    this.input.rows = 1;
    this.input.setAttribute("autocapitalize", "off");
    this.input.setAttribute("autocorrect", "off");
    this.input.setAttribute("autocomplete", "off");
    this.input.setAttribute("spellcheck", "false");
    // bottom:0;left:0 — 0높이 스트립 바로 아래(정적 위치)에 놓이면 textarea 가 터미널 칸 밖으로
    // 1px 튀어나와 바깥 스크롤바가 생길 수 있다(ai-explorer f544286).
    this.input.style.cssText =
      "position:absolute;bottom:0;left:0;opacity:0;width:1px;height:1px;padding:0;margin:0;border:none;outline:none;resize:none;pointer-events:auto;";

    this.container.appendChild(this.input);
    parentEl.appendChild(this.container);

    // 포커스를 잃으면 조합은 이어질 수 없다. 조합 중이라고 믿는 채로 blur 가 오면 그 플래그를
    // 지웠어야 할 compositionend 가 사라진 것 — 여기서 초기화한다(keydown 검사의 보조망).
    this.input.addEventListener("blur", () => {
      this.isComposing = false;
    });

    this.input.addEventListener("compositionstart", () => {
      this.isComposing = true;
    });

    this.input.addEventListener("compositionend", (e: CompositionEvent) => {
      this.isComposing = false;
      if (e.data && !this.dedupe.isEcho(e.data, performance.now())) {
        this.cb.scrollToBottom?.();
        this.cb.sendToPty(e.data);
        this.dedupe.committed(e.data, performance.now());
      }
      // 일부 브라우저는 직후 조합값으로 input 이벤트를 또 쏜다. 여기서 비우면
      // 그 input 이벤트가 no-op 이 된다.
      this.input!.value = "";
    });

    this.input.addEventListener("input", (e: Event) => {
      const ev = e as InputEvent;
      // IME 없는 순수 타이핑이 여기로(insertText). Enter 는 keydown 에서 '\r' 로
      // 보내므로 insertLineBreak 는 무시(이중 전송 방지).
      if (this.isComposing) return;
      if (ev.inputType === "insertLineBreak") return;
      const val = this.input!.value;
      // 조합 중 클릭하면 IME 가 방금 확정한 글자를 insertText 로 한 번 더 넣는다(성능능).
      if (val && !this.dedupe.isEcho(val, performance.now())) {
        this.cb.scrollToBottom?.();
        this.cb.sendToPty(val);
      }
      this.input!.value = "";
    });

    this.input.addEventListener("keydown", (e: KeyboardEvent) => {
      this.dedupe.keydown();
      // 끊긴 조합 자가 복구: compositionend 를 잃으면(조합 중 포커스 이동, 부하 중 이벤트 유실)
      // isComposing 이 true 로 남아 이후 키를 모두 삼킨다 — 한글이 조합되지 않다가 '?' 같은
      // 비조합 문자를 쳐야 풀렸다. 브라우저의 e.isComposing 은 실제 조합 중에만 true 이므로,
      // 우리는 조합 중이라는데 브라우저는 아니라면 낡은 상태 — 지우고 이 키를 처리한다.
      if (this.isComposing && !e.isComposing) this.isComposing = false;
      if (this.isComposing) {
        // 조합 중 Ctrl/Meta 단축키 차단 — Ctrl+Z 는 진행 중 자모를 되돌려 IME 상태를
        // 깨고, Ctrl+A 는 (보이지 않는) 조합을 선택한다. "글자가 갑자기 사라짐"의
        // 최대 원인.
        if (e.ctrlKey || e.metaKey) e.preventDefault();
        return;
      }

      const action = keyAction(e, { aiCli: this.cb.aiCli === true, hasSelection: this.cb.hasSelection() });
      if (!action) return;
      e.preventDefault();
      if ("paste" in action) this.cb.paste();
      else if ("copy" in action) this.cb.copySelection();
      else {
        this.cb.scrollToBottom?.();
        this.cb.sendToPty(action.send);
      }
    });

    // 우클릭 등으로 이 textarea 에 도착한 native paste → host 붙여넣기로 위임.
    // (Ctrl+V 는 위 keydown 에서 preventDefault 하므로 native paste 는 안 뜬다 →
    //  이중 실행 없음.)
    this.input.addEventListener("paste", (e: ClipboardEvent) => {
      e.preventDefault();
      this.cb.paste();
    });
  }

  /** `pointer` — 마우스 누름이 주는 포커스. Chromium 은 마우스 포커스가 한 번도 없던 상태에서 스크립트 포커스를 키보드
   *  포커스로 보고 :focus-visible 테두리를 그리므로 focusVisible:false 를 붙인다(커밋 662471f; DOM 타입에는 아직 없다).
   *  키보드로 돌려주는 경우(Esc 반환 등)는 생략한다. */
  focus(options?: { pointer?: boolean }): void {
    this.input?.focus(
      options?.pointer
        ? ({ preventScroll: true, focusVisible: false } as FocusOptions)
        : { preventScroll: true },
    );
  }

  detach(): void {
    this.container?.remove();
    this.container = null;
    this.input = null;
  }
}
