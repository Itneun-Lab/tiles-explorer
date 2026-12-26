/** Framework-free popup plumbing shared by `usePopup` (Escape stack, Tab trap,
 *  viewport clamp, focus restore). Kept free of React so it can be unit tested. */

export interface PopupEntry {
  /** Popup root; used to tell whether an open native <dialog> is this popup or one above it. */
  el: () => Element | null;
  close: () => void;
}

const stack: PopupEntry[] = [];
let installed = false;

function onEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.isComposing) return;
  const top = stack[stack.length - 1];
  if (!top) return;
  // A native modal dialog this popup does not live in (e.g. one a library opened) is above us.
  const dialogs = document.querySelectorAll('dialog[open]');
  const modal = dialogs[dialogs.length - 1];
  const el = top.el();
  if (modal && !(el && modal.contains(el))) return;
  // Library modals (file-explorer properties/confirm) are aria-modal divs with their own
  // Escape handling; one that isn't any registered popup is above us, so leave Esc to it.
  const ours = (node: Element) => stack.some(entry => { const root = entry.el(); return !!root && (root === node || root.contains(node) || node.contains(root)); });
  if ([...document.querySelectorAll('[aria-modal="true"]')].some(node => !ours(node))) return;
  // Window capture runs before every other keydown listener: only the topmost popup
  // reacts, and nothing underneath (file list, terminal, viewer) ever sees this Escape.
  event.preventDefault();
  event.stopImmediatePropagation();
  top.close();
}

/** Register a popup as topmost; returns the unregister function. */
export function pushPopup(entry: PopupEntry): () => void {
  stack.push(entry);
  if (!installed) { window.addEventListener('keydown', onEscape, true); installed = true; }
  return () => {
    const index = stack.lastIndexOf(entry);
    if (index >= 0) stack.splice(index, 1);
    if (!stack.length && installed) { window.removeEventListener('keydown', onEscape, true); installed = false; }
  };
}

export const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const shown = (element: Element | null): element is HTMLElement =>
  !!element?.isConnected && (element as HTMLElement).getClientRects().length > 0;

export function focusables(root: Element, selector = FOCUSABLE): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(shown);
}

/** Where Tab must wrap to, or null when the browser's own movement stays inside the popup. */
export function tabWrapTarget(items: readonly HTMLElement[], active: Element | null, shift: boolean): HTMLElement | null {
  const first = items[0], last = items[items.length - 1];
  if (!first || !last) return null;
  const inside = !!active && items.includes(active as HTMLElement);
  if (shift) return !inside || active === first ? last : null;
  return !inside || active === last ? first : null;
}

/** Which way an arrow key moves among a dialog's buttons: 1 (→/↓), -1 (←/↑), or 0 for any other key or a chord. */
export function arrowStep(event: { key: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }): number {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0;
  return event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
}

/** The button an arrow key moves to in a row of buttons, wrapping like a Windows message box;
 *  null when `active` is not one of them or there is nowhere else to go. */
export function arrowTarget<T>(items: readonly T[], active: unknown, step: number): T | null {
  const at = items.indexOf(active as T);
  if (!step || at < 0 || items.length < 2) return null;
  return items[(at + step + items.length) % items.length];
}

/** Shift `start` so [start, start+size] fits in [margin, limit-margin] (pins to margin if too big). */
export function clampAxis(start: number, size: number, limit: number, margin = 8): number {
  return Math.max(margin, Math.min(start, limit - size - margin));
}

/** What started the action a script focus belongs to. */
export type InputOrigin = 'mouse' | 'keyboard';

// The latest key or pointer press in this window (null before the first one).
let lastInput: InputOrigin | null = null;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('keydown', () => { lastInput = 'keyboard'; }, true);
  window.addEventListener('pointerdown', () => { lastInput = 'mouse'; }, true);
}
export function lastInputOrigin(): InputOrigin | null { return lastInput; }

/** Options for a focus given from script. Chromium draws such a focus as keyboard focus (the outline) until some
 *  mouse focus has happened, and again after any key, so a menu or rename that the mouse started showed an outline
 *  the first time, or after the typed name was confirmed with Enter. Only a keyboard-started action keeps it.
 *  `focusVisible` is not in TypeScript's DOM types yet. */
export function focusOptions(origin: InputOrigin | null = lastInput): FocusOptions {
  return (origin === 'keyboard' ? { preventScroll: true } : { preventScroll: true, focusVisible: false }) as FocusOptions;
}

/** A button's click came from Enter/Space (detail 0) or from the mouse. */
export function clickOrigin(event: { detail: number }): InputOrigin {
  return event.detail === 0 ? 'keyboard' : 'mouse';
}

/** Where focus goes inside a pane, best target first. Tried one by one: a single combined selector
 *  returns the first match in DOM order, which in a folder pane is a favorite in the tree (it then showed
 *  its focus ring and remove button) rather than the file list. */
const PANE_FOCUS = ['.fe-file-list', '.cm-proxy-input', '.vl-player-wrap', '[tabindex]:not([tabindex="-1"])'];

function focusActivePaneNow(origin?: InputOrigin | null) {
  const pane = document.querySelector<HTMLElement>('.tab-content:not([style*="none"])');
  if (!pane) return;
  for (const selector of PANE_FOCUS) {
    const target = Array.from(pane.querySelectorAll<HTMLElement>(selector)).find(shown);
    if (target) { target.focus(focusOptions(origin === undefined ? lastInput : origin)); return; }
  }
}

/** Only when focus fell onto <body> (a removed input/menu): hand it to the active tab's working area.
 *  `origin` is what started the action (default: the latest input); only a keyboard one shows the outline. */
export function restoreFocusToActivePane(origin?: InputOrigin) {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    focusActivePaneNow(origin);
  });
}

/** Put focus back on `previous`, or the active pane when it is gone. Leaves focus alone
 *  when something else deliberately took it, or another dialog is open. */
export function restoreFocusNow(previous: HTMLElement | null, origin?: InputOrigin) {
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) return;
  if (document.querySelector('dialog[open]')) return;
  if (shown(previous)) previous.focus(focusOptions(origin === undefined ? lastInput : origin));
  else focusActivePaneNow(origin);
}
