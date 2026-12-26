// ai-explorer-web src/web-client/src/lib/terminal/WriteQueue.ts 이식(f22233b, 2026-12-22) 중 쓰기 분할·완료 콜백 배압만.
// 원본의 attach 재생(replay)·정지 감시(onStalled)는 이 앱에 해당 없어 뺐다(PTY 재접속 없음).
// 원본과 다른 점: 완료 콜백이 끝내 오지 않는 경우(xterm 파서 예외, 가려진 창의 느린 타이머)를 위해
// STALL_MS 뒤에 문을 열어 출력이 영원히 멈추지 않게 한다. xterm 은 쓰기를 순서대로 쌓으므로 다음 조각을
// 먼저 보내도 순서는 안 바뀐다.
/**
 * PTY 출력(DataBuffer 가 프레임당 하나로 합친 것)을 `term.write` 로 넘기는 길.
 *
 * 합친 덩어리를 통째로 쓰면 수 MB 쓰기 한 번이 UI 스레드를 막고, xterm 파서도 큰 쓰기에서 이상해진다
 * (모자이크 글리프, 새는 CSI). 그래서 한 번에 ~64KB 까지만 쓰고, 다음 조각은 xterm 이 앞 조각을
 * 처리했다고 알려 올 때(write 콜백)까지 기다렸다가 다음 프레임에 보낸다 — 프레임 사이에 그릴 틈이 생긴다.
 *
 * 첫 조각은 받는 즉시 쓴다(DataBuffer 가 이미 프레임을 기다렸으므로). 숨겨진 문서는 rAF 가 안 오고
 * 타이머도 느리므로 조각 없이 쌓인 것을 한 번에 쓴다.
 */

/** 한 번의 term.write 가 넘길 최대 글자 수. */
export const MAX_WRITE_CHARS = 64_000;
/** rAF 가 안 올 때(가려졌다고 잘못 판단된 창) 다음 조각을 보낼 최대 대기. */
export const DRAIN_FALLBACK_MS = 250;
/** 쓰기 하나의 완료 콜백을 이만큼 못 받으면 막힌 것으로 보고 문을 연다. 64KB 는 수 ms 면 끝난다. */
export const STALL_MS = 5_000;

/** 서로게이트 쌍을 가르지 않는 자르기 길이. */
export function safeChunkLength(value: string, maxLength: number): number {
  if (value.length <= maxLength) return value.length;
  if (maxLength <= 0) return 0;
  const last = value.charCodeAt(maxLength - 1);
  if (last >= 0xd800 && last <= 0xdbff) return maxLength === 1 ? 0 : maxLength - 1;
  return maxLength;
}

export interface WriteQueueOptions {
  /** xterm 의 `write(data, callback)`: 파서가 data 를 처리하면 done 이 불린다. */
  write: (data: string, done: () => void) => void;
  /** 문서가 숨겨졌는지(rAF 가 안 오는 상태). */
  isHidden: () => boolean;
  /** 다음 조각을 보낼 시점 예약 — 기본은 rAF 와 250ms 타이머 중 먼저 오는 쪽. cancel 로 취소한다. */
  schedule?: (fn: () => void) => unknown;
  cancel?: (handle: unknown) => void;
  /** 시험용 — 완료 콜백 감시 타이머. 기본 setTimeout/clearTimeout. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface FrameOrTimer { raf: number; timer: ReturnType<typeof setTimeout> }

export class WriteQueue {
  private pending = "";
  private writing = false;
  /** 지금 기다리는 쓰기의 번호 — 문을 강제로 연 뒤 늦게 온 옛 콜백이 새 쓰기의 문을 열지 못하게. */
  private seq = 0;
  private scheduled: unknown = null;
  private watchdog: unknown = null;
  private disposed = false;
  private readonly opts: WriteQueueOptions;

  constructor(opts: WriteQueueOptions) { this.opts = opts; }

  /** 이미 걸러진 PTY 출력을 보낸다. */
  enqueue(data: string): void {
    if (this.disposed || data.length === 0) return;
    this.pending += data;
    if (this.opts.isHidden()) { this.writeAll(); return; }
    if (!this.writing && this.scheduled === null) this.drainNext();
  }

  /** 문서가 숨겨졌을 때(visibilitychange) 쌓인 것을 바로 비운다 — 다음 조각이 느린 타이머만 기다리지 않게. */
  drainHidden(): void {
    if (!this.disposed && this.opts.isHidden()) this.writeAll();
  }

  /** 쌓인 것이 얼마나 되는지(시험·진단용). */
  get pendingLength(): number { return this.pending.length; }

  dispose(): void {
    this.disposed = true;
    this.pending = "";
    this.cancelScheduled();
    this.clearWatchdog();
  }

  /** 숨겨진 문서: 조각·콜백 없이 쌓인 것을 한 번에 쓴다. xterm 이 쓰기를 순서대로 처리한다. */
  private writeAll(): void {
    this.cancelScheduled();
    if (this.pending.length === 0) return;
    const all = this.pending;
    this.pending = "";
    this.opts.write(all, () => { /* 받았다는 것만 필요 */ });
  }

  private drainNext(): void {
    if (this.disposed || this.writing || this.pending.length === 0) return;
    const n = safeChunkLength(this.pending, MAX_WRITE_CHARS);
    if (n === 0) return;
    const chunk = this.pending.slice(0, n);
    this.pending = this.pending.slice(n);
    this.writing = true;
    const mine = ++this.seq;
    const release = (): void => {
      if (this.seq !== mine || !this.writing) return;
      this.writing = false;
      this.clearWatchdog();
      if (this.disposed || this.pending.length === 0) return;
      if (this.opts.isHidden()) this.writeAll();
      else this.scheduleDrain();
    };
    this.watchdog = (this.opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms)))(release, STALL_MS);
    this.opts.write(chunk, release);
  }

  private scheduleDrain(): void {
    if (this.scheduled !== null) return;
    const fire = (): void => {
      this.cancelScheduled();
      this.drainNext();
    };
    this.scheduled = (this.opts.schedule ?? frameOrTimeout)(fire);
  }

  private cancelScheduled(): void {
    if (this.scheduled === null) return;
    (this.opts.cancel ?? cancelFrameOrTimeout)(this.scheduled);
    this.scheduled = null;
  }

  private clearWatchdog(): void {
    if (this.watchdog === null) return;
    (this.opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.watchdog);
    this.watchdog = null;
  }
}

/** rAF 와 타이머 경주: rAF 는 그리기에 맞춘 배칭을 주고, 타이머는 rAF 가 멈춘 창에서도 돈다. */
function frameOrTimeout(fn: () => void): FrameOrTimer {
  const handle = {
    raf: requestAnimationFrame(fn),
    timer: setTimeout(fn, DRAIN_FALLBACK_MS),
  };
  return handle;
}

function cancelFrameOrTimeout(handle: unknown): void {
  const h = handle as FrameOrTimer;
  cancelAnimationFrame(h.raf);
  clearTimeout(h.timer);
}
