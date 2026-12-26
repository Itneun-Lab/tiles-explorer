/** All indices are zero-based. Renderers own geometry and completion timing. */
export interface PageRequest {
  readonly page: number;
  readonly session: number;
  readonly sequence: number;
}

/** Coordinates requested pages, observed pages, and stale async completions. */
export class DocumentNavigation {
  private count = 0;
  private observed = 0;
  private epoch = 0;
  private sequence = 0;
  private request: PageRequest | null = null;
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly publish: (page: number) => void) {}

  get current(): number { return this.request?.page ?? this.observed; }
  get pending(): PageRequest | null { return this.request; }
  get session(): number { return this.epoch; }

  reset(count = 0): number {
    this.invalidate();
    this.setCount(count);
    this.observed = 0;
    this.publish(0);
    return this.epoch;
  }

  invalidate(): void {
    this.epoch++;
    this.request = null;
    this.count = 0;
    this.tail = Promise.resolve();
  }

  setCount(count: number): void { this.count = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0; }
  isSession(session: number): boolean { return session === this.epoch; }

  begin(page = this.current): PageRequest | null {
    if (!Number.isFinite(page) || this.count === 0) return null;
    this.request = Object.freeze({
      page: Math.max(0, Math.min(this.count - 1, Math.trunc(page))),
      session: this.epoch, sequence: ++this.sequence,
    });
    return this.request;
  }

  isCurrent(request: PageRequest): boolean { return this.request === request && this.isSession(request.session); }

  observe(page: number): void {
    if (this.request || !Number.isInteger(page) || page < 0 || page >= this.count) return;
    this.observed = page;
    this.publish(page);
  }

  complete(request: PageRequest, visiblePage: number): void {
    if (!this.isCurrent(request)) return;
    this.request = null;
    this.observe(visiblePage);
  }

  fail(request: PageRequest): boolean {
    if (!this.isCurrent(request)) return false;
    this.request = null;
    return true;
  }

  /** Serialize imperative renderer mutations; obsolete queued work is skipped. */
  run(request: PageRequest, operation: () => Promise<void>): Promise<void> {
    const job = this.tail.then(async () => {
      if (this.isCurrent(request)) await operation();
    });
    this.tail = job.catch(() => {});
    return job;
  }
}
