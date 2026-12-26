import type { Terminal } from "@xterm/xterm";

export interface ImeGuardConfig {
  /** compositionstart 후 이 시간(ms) 안에 compositionend 가 안 오면 강제 복구. */
  stuckTimeout: number;
  /** PTY 출력 후 desync 판정까지의 유예(ms). */
  desyncGracePeriod: number;
}

const DEFAULT_CONFIG: ImeGuardConfig = {
  stuckTimeout: 15000,
  desyncGracePeriod: 500,
};

/**
 * xterm.js textarea 의 조합(composition) 수명주기를 감시해 한글 IME desync 를
 * 복구한다. ai-explorer(Electron→web) 이식. 주요 트리거:
 *
 *   1. stuck-timeout — stuckTimeout 안에 compositionend 미발생(조합 중 포커스
 *      유실 등).
 *   2. pty-output-desync — 조합 중에 PTY 가 출력을 냄 = CLI 가 (부분!) 입력을
 *      이미 에코해 textarea 상태와 화면이 어긋남.
 *
 * 복구는 비파괴적: blur + RAF focus 로 Chromium 내부 조합 상태만 리셋한다.
 *
 * 프록시 모드(ProxyInput 이 입력을 소유)에서도, 포커스가 xterm textarea 로
 * 돌아가 그쪽에서 조합이 일어나는 경우의 안전망으로 계속 붙여둔다.
 */
export class ImeGuard {
  private isComposing = false;
  private stuckTimer: ReturnType<typeof setTimeout> | null = null;
  private desyncTimer: ReturnType<typeof setTimeout> | null = null;
  private disposables: (() => void)[] = [];

  constructor(
    private term: Terminal,
    private config: ImeGuardConfig = DEFAULT_CONFIG,
  ) {}

  attach(): void {
    const textarea = this.term.textarea;
    if (!textarea) return;

    const onStart = this.handleCompositionStart.bind(this);
    const onEnd = this.handleCompositionEnd.bind(this);

    // capture:true — xterm 의 CompositionHelper 보다 먼저 실행돼 상태를 미리 반영.
    textarea.addEventListener("compositionstart", onStart, true);
    textarea.addEventListener("compositionend", onEnd, true);

    this.disposables.push(
      () => textarea.removeEventListener("compositionstart", onStart, true),
      () => textarea.removeEventListener("compositionend", onEnd, true),
    );
  }

  detach(): void {
    this.clearTimers();
    for (const dispose of this.disposables) dispose();
    this.disposables = [];
  }

  /** PTY 출력 write 경로에서 호출. 조합 중이면 desync 검사를 예약한다. */
  onPtyOutput(): void {
    if (!this.isComposing) return;
    if (this.desyncTimer) clearTimeout(this.desyncTimer);
    this.desyncTimer = setTimeout(() => {
      if (this.isComposing) this.recover();
    }, this.config.desyncGracePeriod);
  }

  private handleCompositionStart(): void {
    this.isComposing = true;
    this.clearStuckTimer();
    this.stuckTimer = setTimeout(() => {
      if (this.isComposing) this.recover();
    }, this.config.stuckTimeout);
  }

  private handleCompositionEnd(): void {
    this.isComposing = false;
    this.clearTimers();
  }

  private recover(): void {
    this.isComposing = false;
    this.clearTimers();
    const textarea = this.term.textarea;
    if (textarea && document.activeElement === textarea) {
      textarea.blur();
      requestAnimationFrame(() => textarea.focus({ preventScroll: true }));
    }
  }

  private clearTimers(): void {
    this.clearStuckTimer();
    if (this.desyncTimer) {
      clearTimeout(this.desyncTimer);
      this.desyncTimer = null;
    }
  }

  private clearStuckTimer(): void {
    if (this.stuckTimer) {
      clearTimeout(this.stuckTimer);
      this.stuckTimer = null;
    }
  }
}
