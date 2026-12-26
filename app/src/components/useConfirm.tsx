import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Theme } from "../state/theme";
import { arrowStep, arrowTarget, focusables } from "./popupCore";
import { usePopup } from "./usePopup";

function ConfirmDialog({ message, theme, finish }: {
  message: string; theme: Theme; finish: (accepted: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const messageId = useId();
  // Esc cancels only this dialog; keys typed here never reach the pane that asked.
  const popup = usePopup({ onClose: () => finish(false), ref: dialog });
  // ←/→ move between 취소 and 확인 like a Windows message box; Enter presses the one chosen.
  const onKeyDown = (event: React.KeyboardEvent) => {
    const row = (event.target as Element).closest?.(".app-confirm-actions");
    const target = row ? arrowTarget(focusables(row), event.target, arrowStep(event)) : null;
    if (target) { event.preventDefault(); target.focus({ preventScroll: true }); }
    popup.onKeyDown(event);
  };
  useEffect(() => {
    dialog.current?.showModal();
    return () => { dialog.current?.close(); };
  }, []);
  return createPortal(
    <dialog ref={dialog} className="app-confirm" data-theme={theme}
      aria-labelledby={titleId} aria-describedby={messageId} aria-modal="true" onKeyDown={onKeyDown}
      onCancel={(event) => { event.preventDefault(); finish(false); }}>
      <h2 id={titleId}>작업 확인</h2>
      <p id={messageId}>{message}</p>
      <div className="app-confirm-actions">
        <button autoFocus onClick={() => finish(false)}>취소</button>
        <button className="app-confirm-accept" onClick={() => finish(true)}>확인</button>
      </div>
    </dialog>, document.body,
  );
}

/** Keep confirmation local to its owner; an unmounted pane cancels its request. */
export function useConfirm(theme: Theme) {
  const [message, setMessage] = useState<string | null>(null);
  const pending = useRef<((accepted: boolean) => void) | null>(null);
  const finish = useCallback((accepted: boolean) => {
    const resolve = pending.current;
    pending.current = null;
    setMessage(null);
    resolve?.(accepted);
  }, []);
  const confirm = useCallback((text: string) => {
    if (pending.current) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
      pending.current = resolve;
      setMessage(text);
    });
  }, []);
  useEffect(() => () => {
    pending.current?.(false);
    pending.current = null;
  }, []);
  const confirmation = message === null ? null : <ConfirmDialog message={message} theme={theme} finish={finish} />;
  return { confirm, confirmation };
}
