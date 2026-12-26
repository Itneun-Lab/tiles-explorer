/** The thin notice under the title bar about app updates. It never takes the focus or installs by itself. */
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { flushAppState } from "../state/app";
import { withParticle } from "../state/koreanParticle";
import type { Theme } from "../state/theme";
import { dismissUpdate, installUpdate, openReleasePage, updateNotice, useUpdate, type UpdateNotice } from "../state/update";
import { arrowStep, arrowTarget, focusOptions, focusables, restoreFocusToActivePane } from "./popupCore";
import { usePopup } from "./usePopup";

/** "v2.1.1로", "v2.1.3으로": ㅇ·ㅁ endings (영·삼·육) take 으로, ㄹ and vowels take 로. */
const toVersion = (version: string) => `v${version}${/[036]$/.test(version) ? "으로" : "로"}`;

function message(notice: UpdateNotice): string | null {
  switch (notice.kind) {
    case "updated":
      return `${toVersion(notice.version)} 업데이트했습니다.`;
    case "failure":
      return `v${notice.version} 업데이트를 설치하지 못했습니다. ${notice.restored
        ? "이전 버전으로 되돌렸습니다."
        : "이전 버전을 완전히 되돌리지 못했습니다. 백업은 업데이트 폴더에 남아 있습니다."}`;
    case "ready": {
      const when = (notice.onNextStart ? " 다음에 앱을 시작할 때 설치합니다." : "")
        + (notice.elevated ? " 설치는 일반 권한으로 하고, 끝나면 관리자 권한으로 다시 엽니다(사용자 계정 컨트롤 확인)." : "");
      return `새 버전 ${withParticle(`v${notice.version}`, "을/를")} 받아 두었습니다.${when}`;
    }
    case "available":
      return `새 버전 ${withParticle(`v${notice.version}`, "이/가")} 있습니다.`;
    case "error":
      return null;
  }
}

function InstallDialog({ version, elevated, terminals, theme, installing, onAccept, onCancel }: {
  version: string; elevated: boolean; terminals: number; theme: Theme; installing: boolean; onAccept: () => void; onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const messageId = useId();
  // Once the install has been asked for there is nothing left to cancel.
  const close = () => { if (!installing) onCancel(); };
  const popup = usePopup({ onClose: close, ref: dialog });
  // Same keys as the app's 작업 확인 dialog: ←/→ move between the buttons.
  const onKeyDown = (event: ReactKeyboardEvent) => {
    const row = (event.target as Element).closest?.(".app-confirm-actions");
    const target = row ? arrowTarget(focusables(row), event.target, arrowStep(event)) : null;
    if (target) { event.preventDefault(); target.focus({ preventScroll: true }); }
    popup.onKeyDown(event);
  };
  useEffect(() => {
    dialog.current?.showModal();
    // showModal() takes the first button; a stray Enter must not install.
    cancel.current?.focus(focusOptions());
    return () => { dialog.current?.close(); };
  }, []);
  return createPortal(
    <dialog ref={dialog} className="app-confirm" data-theme={theme}
      aria-labelledby={titleId} aria-describedby={messageId} aria-modal="true" onKeyDown={onKeyDown}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <h2 id={titleId}>업데이트 설치</h2>
      <p id={messageId}>
        {elevated
          // The normal-rights install cannot close an administrator's document window; the app refuses while one is open.
          ? `Tiles Explorer를 닫고 ${withParticle(`v${version}`, "을/를")} 일반 권한으로 설치한 뒤 관리자 권한으로 다시 엽니다(사용자 계정 컨트롤 확인). 열린 터미널 탭의 셸과 그 안에서 실행 중인 프로그램도 함께 닫힙니다. 문서 창이 열려 있으면 먼저 닫아 주세요.`
          : `Tiles Explorer를 닫고 ${withParticle(`v${version}`, "을/를")} 설치한 뒤 다시 엽니다. 열린 터미널 탭의 셸과 그 안에서 실행 중인 프로그램, 문서 창도 함께 닫힙니다.`}
        {terminals > 0 && `\n실행 중인 터미널: ${terminals}개`}
      </p>
      <div className="app-confirm-actions">
        <button type="button" className="app-confirm-accept" disabled={installing} onClick={onAccept}>업데이트</button>
        <button type="button" ref={cancel} disabled={installing} onClick={onCancel}>취소</button>
      </div>
    </dialog>, document.body,
  );
}

export default function UpdateBanner({ theme, runningTerminals }: { theme: Theme; runningTerminals: number }) {
  const view = useUpdate();
  const [hiddenVersion, setHiddenVersion] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  /** The version the open confirmation dialog is about. */
  const [asking, setAsking] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  if (!view) return null;
  const notice = updateNotice(view, hiddenVersion, actionError);
  const text = notice && message(notice);

  const close = () => {
    if (!notice) return;
    setActionError(null);
    // The clicked button goes away with the notice: hand a keyboard user's focus back to the pane.
    if (notice.kind === "updated" || notice.kind === "failure") {
      void dismissUpdate().then(() => restoreFocusToActivePane(), () => {});
      return;
    }
    if (notice.kind !== "error") setHiddenVersion(notice.version);
    restoreFocusToActivePane();
  };

  const ask = (version: string) => { setActionError(null); setAsking(version); };

  const install = async () => {
    setInstalling(true);
    // The app exits without a close request, and the workspace is saved with a short delay.
    flushAppState();
    try {
      await installUpdate();
      // The app is ending: the buttons stay disabled.
    } catch (error) {
      setInstalling(false);
      setAsking(null);
      setActionError(String(error));
    }
  };

  const openPage = () => {
    setActionError(null);
    openReleasePage().catch(error => setActionError(String(error)));
  };

  // A mouse press must not move the focus out of the terminal or list in use; Tab still reaches the buttons.
  const keepFocus = (event: ReactMouseEvent) => event.preventDefault();

  return (
    <>
      {notice && (
        <div className="update-banner" role="region" aria-label="업데이트 알림">
          <div className="update-banner-text">
            {text && <span role="status">{text}</span>}
            {notice.error !== null && <span className="update-banner-error" role="alert">{notice.error}</span>}
          </div>
          <div className="update-banner-actions" onMouseDown={keepFocus}>
            {notice.kind === "ready" && (
              <button type="button" className="update-banner-primary" onClick={() => ask(notice.version)}>지금 업데이트</button>
            )}
            {notice.kind === "failure" && notice.retry !== null && (
              <button type="button" className="update-banner-primary" onClick={() => { if (notice.retry !== null) ask(notice.retry); }}>다시 시도</button>
            )}
            {notice.kind === "available" && (
              <button type="button" className="update-banner-primary" onClick={openPage}>릴리스 페이지</button>
            )}
            <button type="button" aria-label="업데이트 알림 닫기" onClick={close}>닫기</button>
          </div>
        </div>
      )}
      {asking !== null && (
        <InstallDialog version={asking} elevated={view.elevated} terminals={runningTerminals} theme={theme} installing={installing}
          onAccept={() => { void install(); }} onCancel={() => setAsking(null)} />
      )}
    </>
  );
}
