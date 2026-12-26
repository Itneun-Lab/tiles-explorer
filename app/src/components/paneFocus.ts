// Focus targets inside a tab's panes, shared by tab restoration (useTabFocus) and Alt+1…9.
// No imports: the unit tests load this file on its own.

export const visible = (element: Element | null): element is HTMLElement =>
  !!element?.isConnected && element.getClientRects().length > 0;
export const usable = (element: HTMLElement | null): element is HTMLElement =>
  visible(element) && !element.matches(':disabled') && !element.closest('[inert]');

/** The working area of a pane or tab: the file list, viewer or terminal input before toolbar buttons. */
export function contentTarget(container: HTMLElement): HTMLElement | null {
  for (const selector of ['.fe-file-list', '.fe-tree-panel', '.view-body', '.cm-proxy-input',
    '.vl-player-wrap', '[tabindex]:not([tabindex="-1"]), button, input, select']) {
    const target = Array.from(container.querySelectorAll<HTMLElement>(selector)).find(usable);
    if (target) return target;
  }
  return null;
}

/** 1…9 for Alt+1…9 (top-row digits, any keyboard layout), else 0. */
export function paneNumber(event: { code: string; altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }): number {
  if (!event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return 0;
  const match = /^Digit([1-9])$/.exec(event.code);
  return match ? Number(match[1]) : 0;
}

/** The tab's shown panes in reading order: top row first, left to right. A merged pane counts at its top-left cell. */
export function panesInOrder(tab: HTMLElement): HTMLElement[] {
  return Array.from(tab.querySelectorAll<HTMLElement>('.pane-cell'))
    .filter(visible)
    .map(pane => ({ pane, box: pane.getBoundingClientRect() }))
    .sort((a, b) => (Math.abs(a.box.top - b.box.top) > 2 ? a.box.top - b.box.top : a.box.left - b.box.left))
    .map(({ pane }) => pane);
}

const lastInPane = new WeakMap<HTMLElement, HTMLElement>();

/** Called for every focus change in the grid, so returning to a pane goes back to where it was left. */
export function rememberPaneFocus(target: HTMLElement) {
  const pane = target.closest<HTMLElement>('.pane-cell');
  if (pane) lastInPane.set(pane, target);
}

/** Focus pane `number` (1-based, reading order). False when the tab has no such pane. */
export function focusPane(tab: HTMLElement, number: number, active: Element | null): boolean {
  const pane = panesInOrder(tab)[number - 1];
  if (!pane) return false;
  if (active && pane.contains(active)) return true;
  const saved = lastInPane.get(pane);
  const target = saved && pane.contains(saved) && usable(saved) ? saved : contentTarget(pane);
  target?.focus({ preventScroll: true });
  return true;
}
