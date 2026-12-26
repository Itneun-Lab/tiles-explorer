import { useCallback, useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { focusOptions, focusables, lastInputOrigin, pushPopup, restoreFocusNow, tabWrapTarget, type InputOrigin } from './popupCore';

export interface PopupOptions {
  /** Defaults to true for components that only mount while the popup is shown. */
  open?: boolean;
  onClose: () => void;
  /** Popup root element. */
  ref: RefObject<HTMLElement | null>;
  /** Keep Tab/Shift+Tab inside the popup (div based modals; native <dialog> already does). */
  modal?: boolean;
  /** Close on a mousedown outside the popup (and outside `ignore`, usually the trigger). */
  outside?: boolean;
  ignore?: string;
  /** Close when the window loses focus (transient menus). */
  blur?: boolean;
  /** Move focus in on open: true = first focusable, string = selector. */
  focus?: boolean | string;
  /** Return focus on close (default true). */
  restore?: boolean;
}

/** Shared popup behavior: topmost-only Escape that never reaches the UI underneath, optional
 *  initial focus, outside/blur dismissal, and focus restore. Spread the returned `onKeyDown` on the
 *  popup root so typed keys (and Tab, when `modal`) stay inside it. */
export function usePopup(options: PopupOptions) {
  const { open = true, ref, outside, blur } = options;
  const latest = useRef(options);
  latest.current = options;
  const previous = useRef<HTMLElement | null>(null);
  /** The input that opened it: a menu opened with the mouse returns focus without the outline even when it
   *  is closed with Esc or Enter. */
  const openedBy = useRef<InputOrigin | null>(null);
  const captured = useRef(false);
  // Read during render: a child's autoFocus runs before this component's effects.
  if (open && !captured.current) {
    captured.current = true;
    const active = document.activeElement as HTMLElement | null;
    previous.current = active && active !== document.body ? active : null;
    openedBy.current = lastInputOrigin();
  }

  useLayoutEffect(() => {
    if (!open) return;
    const root = ref.current;
    const focus = latest.current.focus;
    if (focus && root && !root.contains(document.activeElement)) {
      const target = typeof focus === 'string' ? root.querySelector<HTMLElement>(focus) : focusables(root)[0];
      // Opened with the mouse: no keyboard outline on the first item (see focusOptions).
      target?.focus(focusOptions());
    }
    const remove = pushPopup({ el: () => root, close: () => latest.current.onClose() });
    return () => {
      remove();
      const returnTo = previous.current, origin = openedBy.current ?? 'mouse';
      requestAnimationFrame(() => {
        if (root?.isConnected) return; // effect re-run (StrictMode/deps), not a close
        captured.current = false;
        previous.current = null;
        if (latest.current.restore !== false) restoreFocusNow(returnTo, origin);
      });
    };
  }, [open, ref]);

  useEffect(() => {
    if (!open || (!outside && !blur)) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target && ref.current?.contains(target)) return;
      const ignore = latest.current.ignore;
      if (target && ignore && target.closest?.(ignore)) return;
      latest.current.onClose();
    };
    const onBlur = () => latest.current.onClose();
    if (outside) document.addEventListener('mousedown', onDown, true);
    if (blur) window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [open, outside, blur, ref]);

  const onKeyDown = useCallback((event: ReactKeyboardEvent) => {
    const root = ref.current;
    if (event.key === 'Tab' && latest.current.modal && root) {
      const items = focusables(root);
      const target = tabWrapTarget(items, document.activeElement, event.shiftKey);
      if (!items.length) event.preventDefault();
      else if (target) { event.preventDefault(); target.focus({ preventScroll: true }); }
    }
    event.stopPropagation();
  }, [ref]);
  return { onKeyDown };
}
