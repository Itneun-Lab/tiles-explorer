// ai-explorer-web ProxyInput.ts 의 CommitDeduper 이식(2026-11-25 기준 HEAD). 시험에서 따로 불러오도록
// 의존성 없는 파일로 분리했다.

/**
 * Drops the second copy of a composition commit.
 *
 * Clicking while a 한글 syllable is still composing makes the Windows IME
 * commit it twice: `compositionend` carries the syllable, then the same text
 * arrives again a few ms later as a plain `insertText` input — the CLI got
 * "성능능" (seen 7× in session logs: same syllable twice within 3–8ms, right
 * before the click's focus/mouse reports). Real typing always produces a
 * keydown first, so text equal to the last commit, arriving with no keydown
 * in between and within a short window, is the IME echo and is dropped.
 */
export class CommitDeduper {
  private last: { text: string; at: number } | null = null;

  constructor(private readonly windowMs = 100) {}

  /** A composition was committed with `text`. */
  committed(text: string, now: number): void {
    this.last = { text, at: now };
  }

  /** Any keydown ends the echo window — what follows is real typing. */
  keydown(): void {
    this.last = null;
  }

  /** True when `text` is the IME's duplicate of the last commit. */
  isEcho(text: string, now: number): boolean {
    const l = this.last;
    if (!l) return false;
    this.last = null; // at most one echo per commit
    return text === l.text && now - l.at <= this.windowMs;
  }
}
