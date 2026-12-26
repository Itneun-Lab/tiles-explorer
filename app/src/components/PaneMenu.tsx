import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { fixedCoord } from "../state/uiprefs";
import { clampAxis } from "./popupCore";
import { usePopup } from "./usePopup";

interface Props {
  /** Real (clientX-space) viewport coordinates of the anchor point. */
  x: number;
  y: number;
  /** "right": the menu's right edge sits at x (⋮ buttons); "left": its left edge does. */
  align?: "left" | "right";
  className?: string;
  label: string;
  /** Selector of the trigger; a mousedown on it is left to the trigger's own handler. */
  ignore?: string;
  onClose: () => void;
  children: ReactNode;
}

const ITEMS = '[role="menuitem"]:not(:disabled)';

/** Pane ⋮ / dropdown menu: role=menu, first item focused, Arrow/Home/End navigation, Esc
 *  (topmost only), outside click and window blur dismiss, clamped to the viewport, focus
 *  returns to the trigger. Items are `role="menuitem"` buttons. */
export default function PaneMenu({ x, y, align = "left", className = "pane-action-menu", label, ignore, onClose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const popup = usePopup({ onClose, ref, outside: true, blur: true, ...(ignore ? { ignore } : {}), focus: ITEMS });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    // Anchor first (translate included), then pull the measured box back inside the window.
    node.style.maxHeight = `${fixedCoord(window.innerHeight - 16)}px`;
    node.style.transform = align === "right" ? "translateX(-100%)" : "";
    node.style.left = `${fixedCoord(x)}px`;
    node.style.top = `${fixedCoord(y)}px`;
    const rect = node.getBoundingClientRect();
    const left = clampAxis(rect.left, rect.width, window.innerWidth);
    const top = clampAxis(rect.top, rect.height, window.innerHeight);
    if (left === rect.left && top === rect.top) return;
    node.style.transform = "none";
    node.style.left = `${fixedCoord(left)}px`;
    node.style.top = `${fixedCoord(top)}px`;
  }, [x, y, align]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    popup.onKeyDown(event);
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Tab") { onClose(); return; }
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ITEMS));
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown" ? (at + 1) % items.length
      : event.key === "ArrowUp" ? (at <= 0 ? items.length - 1 : at - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    items[next]?.focus({ preventScroll: true });
  };

  return (
    <div ref={ref} className={className} role="menu" aria-label={label} onKeyDown={onKeyDown}
      style={{ position: "fixed", overflowY: "auto" }}>
      {children}
    </div>
  );
}
