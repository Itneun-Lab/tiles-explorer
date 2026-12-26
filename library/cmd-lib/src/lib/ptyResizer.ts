// ai-explorer-web src/web-client/src/lib/terminal/slotResizer.ts 이식(2026-12-22) — 칸 크기 바뀜을 디바운스하고,
// 극소 크기는 무시하고, 이미 보낸 크기는 다시 보내지 않고, 안정된 뒤 한 번 다시 확인한다.
// 원본은 Svelte 칸·HTTP 에 묶여 있어 측정·적용·전송을 host 로 뺐다(순수 로직, 시험 가능).
/**
 * 칸 크기가 바뀔 때마다(창 끌기 중 매 프레임) pty_resize 를 보내면 TUI 가 매번 다시 그리고 xterm 스크롤백이
 * 다시 흐른다. 그래서:
 *  - 150ms 디바운스.
 *  - 가려진 칸·극소 칸(cols<10 또는 rows<3)은 무시 — 가려진 칸은 display:none 이라 0×0 으로 재어지고,
 *    그 크기를 PTY 에 보내면 숨은 채로 CLI 가 다시 그린다. xterm 도 그 크기로 줄이지 않는다.
 *  - 먼저 xterm 을 로컬로 맞추고(apply), PTY 가 아는 크기와 같으면 보내지 않는다.
 *  - 보낸 뒤 600ms 뒤에 한 번 더 재서, 레이아웃이 안정되며 달라졌으면 바로잡는다.
 */

export const MIN_COLS = 10;
export const MIN_ROWS = 3;
export const RESIZE_DEBOUNCE_MS = 150;
export const RESIZE_VERIFY_MS = 600;
export const DEFAULT_PTY_SIZE: Dims = { cols: 80, rows: 24 };

export interface Dims { cols: number; rows: number }

/** 쓸 수 있는 크기면 그대로, 아니면(없음·NaN·극소) null. */
export function usableDims(d: { cols: number; rows: number } | null | undefined): Dims | null {
  if (!d) return null;
  const { cols, rows } = d;
  if (!Number.isFinite(cols) || !Number.isFinite(rows)) return null;
  if (cols < MIN_COLS || rows < MIN_ROWS) return null;
  return { cols: Math.floor(cols), rows: Math.floor(rows) };
}

/** pty_create 에 넘길 처음 크기: 방금 잰 값 → xterm 의 현재 값 → 80×24 순으로 쓸 수 있는 첫 값. */
export function initialPtySize(proposed: Dims | null | undefined, current: Dims | null | undefined): Dims {
  return usableDims(proposed) ?? usableDims(current) ?? DEFAULT_PTY_SIZE;
}

export interface PtyResizerHost {
  /** 지금 칸에 들어가는 글자 수(렌더러가 정해진 뒤의 FitAddon.proposeDimensions). 가려졌으면 null. */
  measure: () => Dims | null | undefined;
  /** xterm 을 로컬로 먼저 맞춘다(같으면 아무것도 안 함). */
  apply: (d: Dims) => void;
  /** PTY 가 만들어졌는지 — 아니면 로컬만 맞추고 보내지 않는다. */
  isReady: () => boolean;
  /** pty_resize 호출. 실패하면 reject 해 다시 보낼 수 있게 한다. */
  send: (d: Dims) => void | Promise<unknown>;
  /** 시험용 타이머 주입. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export class PtyResizer {
  private timer: unknown = null;
  private verifyTimer: unknown = null;
  private lastSent: Dims | null = null;
  private disposed = false;

  constructor(private readonly host: PtyResizerHost) {}

  /** PTY 를 만들 때 넘긴 크기 — 같은 크기를 다시 보내지 않게 기억한다. */
  markSent(d: Dims): void { this.lastSent = { cols: d.cols, rows: d.rows }; }

  /** 크기가 바뀌었을 수 있다 — 150ms 뒤에 재서 맞춘다. */
  schedule(): void {
    if (this.disposed) return;
    this.clear("timer");
    this.timer = this.setTimer(() => { this.timer = null; this.flush(); }, RESIZE_DEBOUNCE_MS);
  }

  /** 기다리지 않고 바로 재서 맞춘다(탭을 보일 때·PTY 가 막 만들어졌을 때). */
  flushNow(): void {
    if (this.disposed) return;
    this.clear("timer");
    this.flush();
  }

  dispose(): void {
    this.disposed = true;
    this.clear("timer");
    this.clear("verifyTimer");
  }

  private flush(): void {
    const d = usableDims(this.host.measure());
    if (!d) return;
    this.host.apply(d);
    if (!this.host.isReady()) return;
    const last = this.lastSent;
    if (last && last.cols === d.cols && last.rows === d.rows) return;
    this.lastSent = d;
    try {
      const result = this.host.send(d);
      if (result && typeof (result as Promise<unknown>).catch === "function") {
        (result as Promise<unknown>).catch(() => { if (this.lastSent === d) this.lastSent = null; });
      }
    } catch {
      if (this.lastSent === d) this.lastSent = null;
    }
    this.clear("verifyTimer");
    this.verifyTimer = this.setTimer(() => { this.verifyTimer = null; this.schedule(); }, RESIZE_VERIFY_MS);
  }

  private setTimer(fn: () => void, ms: number): unknown {
    return (this.host.setTimer ?? ((f, m) => setTimeout(f, m)))(fn, ms);
  }

  private clear(which: "timer" | "verifyTimer"): void {
    const handle = this[which];
    if (handle === null) return;
    (this.host.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(handle);
    this[which] = null;
  }
}
