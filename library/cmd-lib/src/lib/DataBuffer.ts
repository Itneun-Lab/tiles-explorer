/**
 * xterm.js 쓰기용 RAF 배칭 버퍼 (ai-explorer DataBuffer 이식).
 *
 * PTY 출력 청크를 모아 브라우저 애니메이션 프레임당 한 번의 term.write() 로
 * 합쳐 보낸다 — 이벤트마다 직접 write 하면 대량 출력(AI CLI 가 벽 텍스트를
 * 쏟을 때)에서 한 프레임에 수십 번 write 돼 커서 깜빡임과 파서 스톨이 생긴다.
 *
 * 프레임이 오지 않을 때(2026-11-25, ai-explorer TerminalInstance 의 drain 이식):
 *  - 문서가 숨겨져 있으면(최소화 등) 브라우저가 RAF 를 멈춘다. 예전에는 숨겨질 때 한 번만
 *    비우고 그 뒤 출력은 다시 보일 때까지 쌓였다 → 숨겨진 동안은 받는 즉시 쓴다.
 *  - Chromium 은 가려졌다고 잘못 판단한 창(원격 데스크톱 등)의 RAF 도 멈춘다. 이때는 보이는
 *    상태라 위 검사에 걸리지 않아, 창 크기를 바꿀 때까지 출력이 멈췄다 → RAF 와 250ms 타이머
 *    중 먼저 오는 쪽에서 비운다(타이머는 그런 상태에서도 돈다).
 */
const FALLBACK_MS = 250;

export class DataBuffer {
  private buffer: string[] = [];
  private rafId: number | null = null;
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private visibilityHandler: () => void;
  private readonly fire = () => this.flushImmediate();

  constructor(private onFlush: (data: string) => void) {
    this.visibilityHandler = () => {
      if (document.visibilityState !== "visible") {
        this.flushImmediate();
      }
    };
    document.addEventListener("visibilitychange", this.visibilityHandler);
  }

  push(data: string): void {
    this.buffer.push(data);
    if (document.visibilityState !== "visible") {
      this.flushImmediate();
      return;
    }
    if (this.rafId === null) this.rafId = requestAnimationFrame(this.fire);
    if (this.timerId === null) this.timerId = setTimeout(this.fire, FALLBACK_MS);
  }

  flushImmediate(): void {
    this.cancelScheduled();
    this.flush();
  }

  dispose(): void {
    document.removeEventListener("visibilitychange", this.visibilityHandler);
    this.cancelScheduled();
    this.buffer = [];
  }

  private cancelScheduled(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private flush(): void {
    if (this.buffer.length === 0) return;
    const chunk = this.buffer.join("");
    this.buffer = [];
    this.onFlush(chunk);
  }
}
