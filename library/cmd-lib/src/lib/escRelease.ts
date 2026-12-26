// ai-explorer-web src/web-client/src/lib/escRelease.ts 이식(e4ae57e·d102ff0·b1cb3d4·31fd3b3, 2026-12-22).
// 원본과 다른 점: 시험에서 가짜 window 를 넣을 수 있게 대상(target)을 인자로 받는다.
/**
 * Runs `back` once the Esc that closed a menu is released, not on keydown:
 * a held Esc repeats, and once the terminal has the keyboard the repeats
 * would reach the CLI (an Esc to a working CLI stops it). Leaving the window
 * or a click before the release cancels it: the click may have put the
 * keyboard somewhere else, and the release must not take it back from there.
 * A key typed before the release does not cancel it (fast typing overlaps
 * the release; the keyboard still goes back).
 */
export type EscReleaseTarget = Pick<Window, "addEventListener" | "removeEventListener">;

export function onEscRelease(back: () => void, target: EscReleaseTarget = window): void {
  const done = (): void => {
    target.removeEventListener("keyup", up, true);
    target.removeEventListener("pointerdown", done, true);
    target.removeEventListener("blur", done);
  };
  const up = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape") return;
    done();
    back();
  };
  target.addEventListener("keyup", up, true);
  target.addEventListener("pointerdown", done, true);
  target.addEventListener("blur", done);
}
