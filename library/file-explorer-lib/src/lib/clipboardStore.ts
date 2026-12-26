/** Module-level shared clipboard store.
 *
 * All FileExplorer panes in the same JS context (same window) read and write
 * through these functions so Ctrl+C in pane A is visible to Ctrl+V in pane B.
 * Subscribers are notified synchronously after every `setClipboard` call so
 * React state updates happen in the same event loop turn, keeping UI consistent.
 */

export type Clip = { paths: string[]; mode: 'copy' | 'cut' } | null;

let _clipboard: Clip = null;
const _subscribers = new Set<() => void>();

export function getClipboard(): Clip {
  return _clipboard;
}

export function setClipboard(cb: Clip): void {
  _clipboard = cb;
  for (const fn of _subscribers) {
    fn();
  }
}

/** Subscribe to clipboard changes. Returns an unsubscribe function.
 *  The callback is called (with no arguments) every time `setClipboard` is
 *  invoked — even when the value did not change — so callers can keep their
 *  own derived state in sync without a deep-equal check. */
export function subscribeClipboard(fn: () => void): () => void {
  _subscribers.add(fn);
  return () => { _subscribers.delete(fn); };
}
