// ai-explorer-web src/web-client/src/lib/terminal/cursorGuard.ts 이식(2026-11-25 기준 HEAD).
// 이 앱은 커서 깜빡임을 항상 끄므로 blinkAllowed 는 false(Terminal.tsx).
// 원본과 다른 점: CONTROL_ONLY 정규식의 겹치는 갈래 두 개를 없앴다(아래 주석). 원본은 커서 표시 뒤에
// OSC(제목·링크)나 `ESC ( B`(색 초기화) 가 여러 개 오고 글자가 이어지면 지수적으로 되짚어,
// 24개에 0.4~0.7초, 30개면 수십 초 화면이 멈췄다(2026-11-25 측정).
// 2026-12-22 이식: f22233b(보류한 꼬리를 버릴 때 함께 실린 시퀀스 보존 — 원본은 ?…h/l 모드만, 여기는 커서 보이기·동기 출력 끝만 빼고 전부), 5cd801d(holdShow — claude 탭은 보류 끔).
/**
 * CursorGuard — keeps the terminal cursor calm under TUI redraw storms.
 *
 * Problem (measured on codex 0.155.1 session logs): the TUI redraws its
 * "thinking" animation as a two-frame cycle. Frame A draws the particles and
 * ends with `ESC[?25h` (show cursor) while the cursor still sits on the last
 * cell it drew — often the new status row — then ~15ms later frame B moves
 * the cursor back to the composer. 15ms is about one display refresh, so the
 * two frames land in different paints ~98% of the time and the cursor is
 * visibly drawn in the wrong place 6–7 times a second. 0.155.x left the cursor
 * away from the composer in 47% of animation frames (0.154: 16–20%), which is
 * why the flicker got noticeably worse after that upgrade.
 *
 * Two independent fixes, both applied to the raw PTY stream before xterm:
 *
 * 1. Cursor-show hold-back. When a chunk ENDS with a show-cursor tail
 *    (`ESC[?25h` followed only by control sequences such as DECSCUSR or the
 *    synchronized-output end), the tail is withheld for `holdMs`. If the next
 *    chunk arrives inside that window and hides the cursor again, the withheld
 *    show is dropped — the intermediate cursor position never reaches the
 *    screen. If output settles, the tail is emitted via `emit` so the cursor
 *    appears normally (40ms late, imperceptible). Text is never delayed.
 *
 *    Exception: a show that puts the cursor back exactly where the last
 *    visible cursor was (`ESC[r;cH` right before the show) passes through at
 *    once. Claude Code redraws its spinner ~10×/s as `hide … CUP(composer)
 *    show`; withholding each of those blanked the composer cursor for 40ms
 *    every frame — the composer visibly flickered during claude output.
 *
 * 2. Blink authority. TUIs (codex, agy) send DECSCUSR `ESC[0 q` every frame
 *    and xterm.js turns that into `cursorBlink = true`, silently overriding
 *    the user's setting. When the user has blink OFF, odd (blinking) DECSCUSR
 *    styles are rewritten to their even (steady) twins; style is preserved.
 *
 * Escape sequences split across chunk boundaries are reassembled via a small
 * carry, like Csi3JStripper.
 */

const ESC = '\x1b';
const SHOW = `${ESC}[?25h`;
const HIDE = `${ESC}[?25l`;
const SYNC_END = `${ESC}[?2026l`;

/** A string made only of control sequences (no printable text).
 *  Each sequence can be read only one way, so a failed match is linear. The OSC body excludes ESC
 *  (it ends at BEL or ESC \), so one OSC can no longer run on over the next ones and the text between
 *  them; charset designations take only digits, since `ESC ( B` and the like are already other
 *  2-byte escapes. Together the alternatives still accept the same sequences as before. */
const CONTROL_ONLY = new RegExp(
  '^(?:'
  + '\\x1b\\[[0-9;?]*[ -/]*[@-~]'             // CSI … final
  + '|\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)' // OSC … BEL/ST
  + '|\\x1b[()*+][0-9]'                       // charset designations with a digit (ESC ( 0)
  + '|\\x1b[=>78DEHM]'                        // keypad modes, save/restore, index
  + '|\\x1b[ -/][@-~]'                        // other 2-byte escapes (ESC ( B …)
  + '|[\\r\\x00]'                             // harmless bare controls
  + ')*$',
);

/** What survives when a withheld tail is dropped: everything except the show-cursor itself (the thing being
 *  dropped, so the intermediate cursor position never shows) and the synchronized-output end (dropping that just
 *  merges two frames). The rest of a tail is state, not paint — mode switches (ConPTY: `show, ESC[?1049l` after
 *  leaving the alternate screen; bracketed paste, mouse modes), save/restore cursor (`ESC 7`/`ESC 8`), charset
 *  designations (`ESC ( B`), SGR resets, DECSCUSR styles, titles — and losing one leaves xterm in the wrong state
 *  for good. A tail is only ever control sequences (CONTROL_ONLY), so nothing printable is kept by accident.
 *  (ai-explorer-web f22233b kept only the `?…h/l` modes; this keeps everything but the show.) */
export function droppedTailRemainder(tail: string): string {
  return tail.split(SHOW).join('').split(SYNC_END).join('');
}

/** Incomplete trailing CSI (or a lone ESC) that the next chunk will finish. */
const PARTIAL_CSI_AT_END = /\x1b(?:\[[0-9;?]*[ -/]*)?$/;
const MAX_CARRY = 24;

const DECSCUSR = /\x1b\[(\d*) q/g;

/** `ESC[r;cH` followed only by SGR up to the end of the string — i.e. the
 *  cursor position the show that follows will reveal. */
const CUP_BEFORE_SHOW = /\x1b\[(\d*)(?:;(\d*))?H(?:\x1b\[[0-9;]*m)*$/;

/** Where `head` leaves the cursor, if it ends with an absolute move. */
function trailingCup(head: string): string | null {
  const m = CUP_BEFORE_SHOW.exec(head);
  return m ? `${m[1] || 1};${m[2] || 1}` : null;
}

export interface CursorGuardOptions {
  /** Whether the user allows a blinking cursor (Settings › 커서 깜빡임). */
  blinkAllowed: () => boolean;
  /** Receives a withheld show-cursor tail once output has settled. The caller
   *  must write it to the terminal (through its normal write queue). */
  emit: (tail: string) => void;
  /** How long to withhold a trailing show-cursor tail. Default 40ms — longer
   *  than the observed 15ms frame-A→frame-B gap, shorter than anything a
   *  person notices. */
  holdMs?: number;
  /** Withhold trailing show-cursor tails at all. Default true. Off for claude tabs: claude draws each
   *  spinner frame as one self-contained `hide … show` chunk that already ends back at the composer,
   *  so the hold-back only blanked the cursor for 40ms every ~110ms frame. Since claude 2.1.x moves
   *  the cursor relatively (`ESC[2C ESC[4A`), the CUP same-position exception below no longer
   *  recognizes those frames (ai-explorer-web 5cd801d: replaying a real log hid the cursor 40,827 times, raw 6).
   *  The DECSCUSR blink handling stays on either way. */
  holdShow?: boolean;
  /** Timer injection for tests. Defaults to setTimeout/clearTimeout. */
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

export class CursorGuard {
  private carry = '';
  private held: string | null = null;
  /** Cursor position the withheld show would reveal (null = unknown). */
  private heldPos: string | null = null;
  /** Position of the last show that actually reached xterm (null = unknown). */
  private shownPos: string | null = null;
  private timer: unknown = null;
  private readonly holdMs: number;
  private readonly holdShow: boolean;
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private readonly cancel: (handle: unknown) => void;

  constructor(private readonly opts: CursorGuardOptions) {
    this.holdMs = opts.holdMs ?? 40;
    this.holdShow = opts.holdShow ?? true;
    this.schedule = opts.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancel = opts.cancel ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /** Filter one PTY chunk. Returns what should be written to xterm NOW; a
   *  trailing show-cursor tail may be withheld and delivered later via
   *  `emit` (or dropped if the next chunk re-hides the cursor). */
  push(data: string): string {
    let s = this.carry + data;
    this.carry = '';

    // Reassemble a CSI cut off by the chunk boundary (e.g. "ESC[?25" + "h").
    const partial = PARTIAL_CSI_AT_END.exec(s);
    if (partial && s.length - partial.index <= MAX_CARRY) {
      this.carry = s.slice(partial.index);
      s = s.slice(0, partial.index);
    }

    if (!this.opts.blinkAllowed()) s = s.replace(DECSCUSR, (_m, p: string) => `${ESC}[${steadyStyle(p)} q`);

    // Resolve a tail withheld from the previous chunk.
    let prefix = '';
    if (this.held !== null) {
      const held = this.held;
      this.held = null;
      this.cancelTimer();
      // A chunk that re-hides the cursor makes the old show pointless — and
      // dropping it is exactly what removes the wrong-position flash. A
      // continuation that never hides still expects a visible cursor.
      if (!s.includes(HIDE)) {
        prefix = held;
        this.shownPos = this.heldPos;
      } else {
        // Only the show is pointless. Whatever else rode along in the tail is state, not paint (see
        // droppedTailRemainder): it still goes out, ahead of this chunk and with the cursor still hidden.
        prefix = droppedTailRemainder(held);
      }
    }

    // Withhold a trailing show-cursor tail (show + only control sequences).
    const idx = s.lastIndexOf(SHOW);
    if (idx !== -1 && this.holdShow && CONTROL_ONLY.test(s.slice(idx + SHOW.length))) {
      const pos = trailingCup(s.slice(0, idx));
      // Back at the cell the cursor was last shown in: nothing to hide, so
      // show it in the same write as the hide (no blank frame at all).
      if (pos !== null && pos === this.shownPos) return prefix + s;
      this.held = s.slice(idx);
      this.heldPos = pos;
      s = s.slice(0, idx);
      this.timer = this.schedule(() => {
        this.timer = null;
        const tail = this.held;
        this.held = null;
        if (tail !== null) {
          this.shownPos = this.heldPos;
          this.opts.emit(tail);
        }
      }, this.holdMs);
    } else if (idx !== -1) {
      // A show followed by text: the cursor travels with the text.
      this.shownPos = null;
    }

    return prefix + s;
  }

  /** Give back any withheld tail immediately (and stop its timer). */
  flush(): string {
    this.cancelTimer();
    const tail = this.held ?? '';
    if (this.held !== null) this.shownPos = this.heldPos;
    this.held = null;
    return tail;
  }

  dispose(): void {
    this.cancelTimer();
    this.held = null;
    this.carry = '';
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      this.cancel(this.timer);
      this.timer = null;
    }
  }
}

/** DECSCUSR parameter → its steady (non-blinking) twin. 0 means "default",
 *  which xterm.js treats as 1 (blinking block); 1/2 block, 3/4 underline,
 *  5/6 bar — odd blinks, even is steady. */
export function steadyStyle(param: string): number {
  const n = param === '' ? 1 : Number.parseInt(param, 10);
  if (!Number.isFinite(n) || n <= 0) return 2;
  return n % 2 === 1 ? n + 1 : n;
}
