interface SeekMedia {
  currentTime: number;
  duration: number;
  seeking: boolean;
  fastSeek?: (time: number) => void;
}
interface SeekClock {
  now(): number;
  schedule(callback: () => void, delay: number): number;
  cancel(timer: number): void;
}

/** Accumulates user intent without interrupting a decoder's unfinished seek. */
export class SeekController {
  target: number | null = null;
  private held = new Set<string>();
  private queued = false;
  private approximate = false;
  private needsExact = false;
  private inFlight = false;
  private lastIssued = -Infinity;
  private timer: number | null = null;
  private wakeAt = Infinity;

  constructor(private media: () => SeekMedia | null, private clock: SeekClock,
    private display: (time: number) => void) {}

  by(delta: number, key?: string, repeat = false): void {
    const media = this.media();
    if (!media || !Number.isFinite(delta)) return;
    this.to((this.target ?? media.currentTime) + delta, key, repeat);
  }

  to(value: number, key?: string, repeat = false): void {
    const media = this.media();
    if (!media || !Number.isFinite(value) || !Number.isFinite(media.duration) || media.duration <= 0) return;
    if (key) this.held.add(key);
    const target = Math.max(0, Math.min(media.duration, value));
    if (target === (this.target ?? media.currentTime)) return;
    this.target = target;
    this.approximate = !!key && repeat;
    this.queued = true;
    this.display(target);
    this.pump();
  }

  release(key: string): void {
    if (!this.held.delete(key) || this.held.size) return;
    this.finish();
  }

  finish(): void {
    this.held.clear();
    this.approximate = false;
    if (this.target !== null && this.needsExact) this.queued = true;
    this.pump();
  }

  settled(): void {
    this.clearTimer();
    this.inFlight = false;
    this.pump();
  }

  cancel(): void {
    this.clearTimer();
    this.held.clear();
    this.target = null;
    this.queued = this.approximate = this.needsExact = this.inFlight = false;
    this.lastIssued = -Infinity;
  }

  private clearTimer(): void {
    if (this.timer !== null) this.clock.cancel(this.timer);
    this.timer = null;
    this.wakeAt = Infinity;
  }

  private wait(delay: number): void {
    const at = this.clock.now() + delay;
    if (this.timer !== null && this.wakeAt <= at) return;
    this.clearTimer();
    this.wakeAt = at;
    this.timer = this.clock.schedule(() => { this.timer = null; this.wakeAt = Infinity; this.pump(true); }, delay);
  }

  private pump(poll = false): void {
    const media = this.media();
    if (!media || this.target === null) { this.clearTimer(); return; }
    // The poll also recovers when a browser doesn't emit seeked for a no-op.
    if (poll && !media.seeking) this.inFlight = false;
    if (this.inFlight || media.seeking) { this.wait(100); return; }
    if (!this.queued) {
      this.clearTimer();
      if (!this.held.size && !this.needsExact) {
        this.target = null;
        this.display(media.currentTime);
      }
      return;
    }
    const approximate = this.approximate && this.held.size > 0;
    const delay = 100 - (this.clock.now() - this.lastIssued);
    if (approximate && delay > 0) { this.wait(delay); return; }
    this.clearTimer();
    this.queued = false;
    try {
      let fast = false;
      if (approximate && typeof media.fastSeek === 'function') {
        try { media.fastSeek(this.target); fast = true; } catch { /* exact fallback */ }
      }
      if (!fast) media.currentTime = this.target;
      this.needsExact = fast;
      this.inFlight = true;
      this.lastIssued = this.clock.now();
      this.wait(100);
    } catch { this.cancel(); }
  }
}
