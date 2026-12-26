const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="spinbutton"], [role="combobox"]';

/** Focus the clicked viewer without stealing focus from controls or links. */
export function focusDocumentViewer(event: { target: EventTarget; currentTarget: HTMLElement }): void {
  const target = event.target as HTMLElement;
  const control = target.closest?.(`${EDITABLE}, button, a, [tabindex]`);
  if (control && control !== event.currentTarget) return;
  // A press focuses the viewer before the browser's own mouse focus, so Chromium drew it as keyboard focus (the
  // outline) right after startup. `focusVisible` is not in TypeScript's DOM types yet.
  event.currentTarget.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
}

/** Handle bubbling events locally: other panes and editable fields keep their keys. */
export function navigateDocumentKey(
  event: {
    key: string; target: EventTarget; defaultPrevented: boolean;
    ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean;
    nativeEvent: { isComposing: boolean };
    preventDefault(): void; stopPropagation(): void;
  },
  current: number,
  count: number,
  navigate: (page: number) => void,
): void {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  if (count <= 0 || (event.target as HTMLElement).closest?.(EDITABLE)) return;
  const delta = event.key === 'PageDown' ? 1 : event.key === 'PageUp' ? -1 : 0;
  if (!delta) return;
  event.preventDefault();
  event.stopPropagation();
  const target = Math.max(0, Math.min(count - 1, current + delta));
  if (target !== current) navigate(target);
}
