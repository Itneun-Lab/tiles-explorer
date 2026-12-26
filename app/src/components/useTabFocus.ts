import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { contentTarget, usable, visible } from './paneFocus';

// Has a key or pointer been pressed in this window yet? Until then a script's focus is drawn by Chromium as
// keyboard focus, so the list showed its focus outline right after startup, and only then. (WebView2 reports
// navigator.userActivation as already active at launch, so it cannot tell.)
let inputSeen = false;
if (typeof window !== 'undefined') {
  const seen = () => { inputSeen = true; };
  window.addEventListener('keydown', seen, { capture: true, once: true });
  window.addEventListener('pointerdown', seen, { capture: true, once: true });
}

/** Keeps each mounted tab's last working area without retaining closed tabs. */
export default function useTabFocus(hostRef: RefObject<HTMLElement | null>, activeTabId: string) {
  const history = useRef(new WeakMap<HTMLElement, { target: HTMLElement; pane: HTMLElement | null }>());
  const remember = useCallback((target: HTMLElement) => {
    const host = hostRef.current;
    const tab = target.closest<HTMLElement>('.tab-content');
    if (host && tab && host.contains(tab) && visible(target)) {
      history.current.set(tab, { target, pane: target.closest<HTMLElement>('.pane-cell') });
    }
  }, [hostRef]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const host = hostRef.current;
      if (!host || document.querySelector('dialog[open]')) return;
      const tab = host.querySelector<HTMLElement>('.tab-content[data-active="true"]');
      if (!tab || !visible(tab)) return;
      const active = document.activeElement;
      if (active !== document.body && visible(active)) {
        // Keep a click/TabBar selection or an open settings input made meanwhile.
        if (tab.contains(active) || !host.contains(active)) return;
      }
      const saved = history.current.get(tab);
      const savedTarget = saved && tab.contains(saved.target) && usable(saved.target) ? saved.target : null;
      const ownContent = saved?.pane && tab.contains(saved.pane) && visible(saved.pane) ? contentTarget(saved.pane) : null;
      const target = savedTarget ?? ownContent ?? contentTarget(tab);
      // No outline before the first key or click (see inputSeen); after that the browser decides.
      // `focusVisible` is not in TypeScript's DOM types yet.
      target?.focus({ preventScroll: true, ...(inputSeen ? {} : { focusVisible: false }) } as FocusOptions);
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTabId, hostRef]);
  return remember;
}
