/** Which input started an action, for the focus it gives from script afterwards.
 *  Chromium draws a script focus as keyboard focus (:focus-visible) until a mouse focus has happened, and again
 *  after any key. So a rename or dialog started with the mouse and finished with Enter/Esc left an outline on the
 *  list. A mouse-started action asks for no outline; a keyboard-started one is left to the browser.
 *  Self-contained so the library builds on its own (the app's popupCore keeps its own copy of this rule). */
export type InputOrigin = 'mouse' | 'keyboard';

// The latest key or pointer press in this window (null before the first one). A native shell menu sends no DOM
// events, so an action picked from it counts as the right-click (or menu key) that opened it.
let lastInput: InputOrigin | null = null;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('keydown', () => { lastInput = 'keyboard'; }, true);
  window.addEventListener('pointerdown', () => { lastInput = 'mouse'; }, true);
}

/** The latest input, or 'mouse' before any (no outline at startup). */
export function lastInputOrigin(): InputOrigin { return lastInput ?? 'mouse'; }

/** Extra focus options for a focus that ends an action started by `origin`. `focusVisible` is not in
 *  TypeScript's DOM types yet. */
export function focusVisibility(origin: InputOrigin): FocusOptions {
  return (origin === 'keyboard' ? {} : { focusVisible: false }) as FocusOptions;
}
