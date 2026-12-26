/** Page-fit wheel navigation, normalized across pixel/line/page devices. */
export class PageWheel {
  private accumulated = 0;
  private lastInput = -Infinity;
  private lastFlip = -Infinity;
  private direction = 0;

  reset(): void {
    this.accumulated = 0;
    this.lastInput = this.lastFlip = -Infinity;
    this.direction = 0;
  }

  consume(deltaY: number, deltaMode: number, now: number): number {
    if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
    const direction = Math.sign(deltaY);
    if (now - this.lastInput > 180 || direction !== this.direction) this.accumulated = 0;
    this.lastInput = now;
    this.direction = direction;
    if (now - this.lastFlip < 70) return 0;
    this.accumulated += deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 800 : 1);
    if (Math.abs(this.accumulated) < 24) return 0;
    this.accumulated = 0;
    this.lastFlip = now;
    return direction;
  }
}

/** null means ordinary scrolling; zero means Ctrl+wheel was consumed but
 * hasn't accumulated enough input for another zoom step. */
export function consumeDocumentZoom(
  event: Pick<WheelEvent, 'ctrlKey' | 'deltaY' | 'deltaMode' | 'preventDefault' | 'stopPropagation'>,
  wheel: PageWheel,
  now: number,
): number | null {
  if (!event.ctrlKey) { wheel.reset(); return null; }
  event.preventDefault();
  event.stopPropagation();
  return -wheel.consume(event.deltaY, event.deltaMode, now) || 0;
}
