import { useEffect, useLayoutEffect, useState, useRef } from 'react';
import { focusVisibility, lastInputOrigin } from '../lib/focusOrigin';

/* Lightweight modal primitives shared by the file-explorer-lib. Each dialog
 * is a full-window overlay (position: fixed) so it works whether the lib is
 * embedded in a host app pane or running as its own window. The host owns
 * the open/close state via React; these components are presentation-only.
 */

interface BaseProps {
  onCancel: () => void;
}

/** 열려 있는 Esc 소비자 스택 — 가장 위(마지막에 열린) 팝업만 Esc 를 받는다. */
const escapeStack: object[] = [];

export function useEscape(onCancel: () => void, enabled = true) {
  // 핸들러는 ref 로 최신값을 쓰고 등록은 한 번만 — 부모 리렌더로 inline onCancel 이
  // 바뀌어도 스택 순서(열린 순서)가 뒤바뀌지 않는다.
  const latest = useRef(onCancel);
  latest.current = onCancel;
  useEffect(() => {
    if (!enabled) return;
    const token = {};
    escapeStack.push(token);
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && escapeStack[escapeStack.length - 1] === token) {
        e.stopPropagation();
        // Prevent the synthetic bubble from reaching parents too — React
        // re-dispatches the native event after capture-phase listeners run.
        if (typeof e.stopImmediatePropagation === 'function') {
          e.stopImmediatePropagation();
        }
        e.preventDefault();
        latest.current();
      }
    };
    document.addEventListener('keydown', handler, true);
    return () => {
      document.removeEventListener('keydown', handler, true);
      const i = escapeStack.indexOf(token);
      if (i >= 0) escapeStack.splice(i, 1);
    };
  }, []);
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

const ACTIONS = '.fe-modal-actions';

/** ←/→ (and ↑/↓) move between the buttons of a dialog's action row, wrapping like a Windows message box:
 *  취소 ↔ 영구 삭제, or down the name-conflict choices. A text field keeps its arrow keys. From the window
 *  itself (a click on its text) → and ↓ take the first button, ← and ↑ the last. True when the focus moved;
 *  Enter then presses the button it moved to. */
export function moveAmongButtons(e: React.KeyboardEvent): boolean {
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
  if (!step || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  const target = e.target as HTMLElement | null;
  const button = target?.closest?.('button') ?? null;
  const row = button ? button.closest(ACTIONS) : target?.getAttribute?.('role') === 'dialog' ? target.querySelector(ACTIONS) : null;
  if (!row) return false;
  const buttons = Array.from(row.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  if (buttons.length < 2) return false;
  const at = button ? buttons.indexOf(button as HTMLButtonElement) : step > 0 ? -1 : 0;
  if (button && at < 0) return false;
  e.preventDefault();
  buttons[(at + step + buttons.length) % buttons.length].focus({ preventScroll: true });
  return true;
}

/** Trap key events at the modal backdrop so they don't bubble out to host
 *  handlers (e.g. FileList's Enter → open-file, ESC → clear-selection). The
 *  modal still receives keystrokes — autoFocused buttons fire on Enter via
 *  the browser-native button activation, which happens AFTER React's bubble
 *  dispatch and is therefore unaffected by stopPropagation here.
 *  Tab / Shift+Tab 은 모달 안에서만 순환시키고, 방향키는 아래쪽 버튼 사이를 옮긴다. */
function trapKeys(e: React.KeyboardEvent) {
  e.stopPropagation();
  if (moveAmongButtons(e)) return;
  if (e.key !== 'Tab') return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE));
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) { e.preventDefault(); return; }
  const active = document.activeElement as HTMLElement | null;
  if (!active || !e.currentTarget.contains(active)) { e.preventDefault(); first.focus(); return; }
  if (!items.includes(active)) {
    // The window itself (a click on its text) or another element Tab skips: the browser would go on
    // from there in page order and Shift+Tab would leave the window. Take the control after or before it.
    e.preventDefault();
    const after = items.filter(item => active.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING);
    const before = items.filter(item => active.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_PRECEDING);
    (e.shiftKey ? before[before.length - 1] ?? last : after[0] ?? first).focus();
    return;
  }
  if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
}

/** 모달 공통 포커스 처리: 열 때 패널 안(data-autofocus → 첫 포커스 가능 요소)으로
 *  이동, 닫을 때 원래 요소(연결 상태일 때) 또는 목록으로 복귀. */
/** `ownExplorerOnly`: take the focus only when it was in this dialog's own explorer, and hand it back
 *  only when it is still in the dialog — someone typing in another pane of the host keeps typing there. */
export function useModalFocus(panel: React.RefObject<HTMLElement | null>, ownExplorerOnly = false) {
  const origin = useRef(typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null);
  // Opened with the mouse: no keyboard outline on its first control or on the way back, even when it is
  // closed with Enter/Esc (see lib/focusOrigin).
  const openedBy = useRef(lastInputOrigin());
  const host = useRef(origin.current?.closest<HTMLElement>('.fe-root') ?? null);
  useLayoutEffect(() => {
    const el = panel.current;
    const explorer = ownExplorerOnly ? el?.closest<HTMLElement>('.fe-root') ?? null : null;
    const take = !ownExplorerOnly || Boolean(origin.current && explorer?.contains(origin.current));
    if (take) (el?.querySelector<HTMLElement>('[data-autofocus]') ?? el?.querySelector<HTMLElement>(FOCUSABLE) ?? el)?.focus({ preventScroll: true, ...focusVisibility(openedBy.current) });
    return () => {
      const active = document.activeElement;
      if (ownExplorerOnly && active && active !== document.body && !el?.contains(active)) return;
      const target = take && origin.current?.isConnected ? origin.current
        : (take ? host.current : explorer)?.querySelector<HTMLElement>('.fe-file-list');
      target?.focus({ preventScroll: true, ...focusVisibility(openedBy.current) });
    };
  }, [panel]);
}

// ============ PropertiesDialog ============

interface PropertiesDialogProps extends BaseProps {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}

/** 속성 패널 — Esc/바깥 클릭/확인으로 닫고, 포커스는 열 때 확인 버튼, 닫을 때 목록으로. */
export function PropertiesDialog({ icon, title, children, onCancel }: PropertiesDialogProps) {
  useEscape(onCancel);
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel);
  return (
    <div className="fe-props-overlay" onKeyDown={trapKeys} onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div ref={panel} className="fe-props-panel" role="dialog" aria-modal="true" aria-label={`${title} 속성`} tabIndex={-1} onClick={e => e.stopPropagation()}>
        <div className="fe-props-header">
          <span className="fe-props-icon-wrap">{icon}</span>
          <span className="fe-props-title">{title}</span>
          <button className="fe-props-close" aria-label="닫기" onClick={onCancel}>✕</button>
        </div>
        <div className="fe-props-body">{children}</div>
        <div className="fe-props-footer">
          <button className="fe-props-btn" data-autofocus onClick={onCancel}>확인</button>
        </div>
      </div>
    </div>
  );
}

// ============ ConfirmDialog ============

interface ConfirmDialogProps extends BaseProps {
  title: string;
  body: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
}

export function ConfirmDialog({
  title, body, confirmLabel = '확인', cancelLabel = '취소',
  danger = false, onConfirm, onCancel,
}: ConfirmDialogProps) {
  useEscape(onCancel);
  const confirmed = useRef(false);
  const origin = useRef(typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null);
  const host = useRef(origin.current?.closest<HTMLElement>('.fe-root') ?? null);
  const openedBy = useRef(lastInputOrigin());
  const cancelButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    (danger ? cancelButton : confirmButton).current?.focus({preventScroll:true,...focusVisibility(openedBy.current)});
    return () => {
      const target = origin.current?.isConnected ? origin.current : host.current?.querySelector<HTMLElement>('.fe-file-list');
      target?.focus({preventScroll:true,...focusVisibility(openedBy.current)});
    };
  }, [danger]);
  return (
    <div className="fe-modal-backdrop" onKeyDown={trapKeys} onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="fe-modal fe-confirm" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <div className="fe-modal-title">{title}</div>
        <div className="fe-modal-body">{body}</div>
        <div className="fe-modal-actions">
          <button ref={cancelButton} className="fe-modal-btn" onClick={onCancel} autoFocus={danger}>{cancelLabel}</button>
          <button
            ref={confirmButton}
            className={`fe-modal-btn ${danger ? 'fe-modal-btn-danger' : 'fe-modal-btn-primary'}`}
            onClick={() => { if (!confirmed.current) { confirmed.current = true; onConfirm(); } }}
            autoFocus={!danger}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============ ConflictDialog ============

export type ConflictChoice = 'rename' | 'replace' | 'skip';

interface ConflictDialogProps extends BaseProps {
  /** Number of items that would collide. */
  count: number;
  /** Sample of the first conflicting filename to help orient the user. */
  sampleName?: string;
  onChoose: (choice: ConflictChoice) => void;
}

export function ConflictDialog({ count, sampleName, onChoose, onCancel }: ConflictDialogProps) {
  useEscape(onCancel);
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel);
  return (
    <div className="fe-modal-backdrop" onKeyDown={trapKeys} onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div ref={panel} className="fe-modal fe-conflict" role="dialog" aria-modal="true" aria-label="이름 충돌" tabIndex={-1}>
        <div className="fe-modal-title">대상 폴더에 이미 같은 이름이 있어요</div>
        <div className="fe-modal-body">
          <div>
            {count === 1
              ? <>1개 항목이 충돌해요{sampleName ? <> — <code>{sampleName}</code></> : '.'}</>
              : <>{count}개 항목이 충돌해요{sampleName ? <> (예: <code>{sampleName}</code>)</> : ''}.</>}
          </div>
          <div className="fe-modal-hint">어떻게 처리할까요?</div>
        </div>
        <div className="fe-modal-actions fe-modal-actions-stack">
          <button className="fe-modal-btn fe-modal-btn-primary" data-autofocus onClick={() => onChoose('rename')}>
            둘 다 유지 (이름 자동 변경)
          </button>
          <button className="fe-modal-btn fe-modal-btn-danger" onClick={() => onChoose('replace')}>
            대상 파일 교체 (폴더 전체 교체 불가)
          </button>
          <button className="fe-modal-btn" onClick={() => onChoose('skip')}>
            건너뛰기
          </button>
          <button className="fe-modal-btn fe-modal-btn-ghost" onClick={onCancel}>
            취소
          </button>
        </div>
      </div>
    </div>
  );
}

// ============ PasteProgressDialog ============

interface PasteProgressDialogProps extends BaseProps {
  filesDone: number;
  filesTotal: number;
  currentFile: string;
  /** Localized verb ("복사" or "이동"). */
  verb: string;
  /** Cover only this explorer (a pane of a host app) instead of the whole window. Esc cancels only
   *  from inside it: a window-wide Esc would cancel the copy while the user types in another pane. */
  contained?: boolean;
}

export function PasteProgressDialog({
  filesDone, filesTotal, currentFile, verb, onCancel, contained = false,
}: PasteProgressDialogProps) {
  const pct = filesTotal > 0 ? Math.round((filesDone / filesTotal) * 100) : 0;
  // 진행 중 Esc = 취소 버튼과 동일(복사/이동 중단).
  useEscape(onCancel, !contained);
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel, contained);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (contained && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); return; }
    trapKeys(e);
  };
  // A press on the dimmed area would focus the explorer behind it (the nearest focusable ancestor);
  // give the keyboard to this window instead. A copy is never cancelled by a click outside.
  const onBackdropMouseDown = (e: React.MouseEvent) => {
    if (e.target !== e.currentTarget) return;
    e.preventDefault();
    // A mouse focus with the press's default prevented: without focusVisible:false Chromium could draw it as
    // keyboard focus. `focusVisible` is not in TypeScript's DOM types yet.
    panel.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  };
  return (
    <div className={contained ? 'fe-modal-backdrop fe-modal-contained' : 'fe-modal-backdrop'} onKeyDown={onKeyDown} onMouseDown={onBackdropMouseDown}>
      <div ref={panel} className="fe-modal fe-progress" role="dialog" aria-modal="true" aria-label={`${verb} 진행`} tabIndex={-1}>
        <div className="fe-modal-title">{verb} 중…</div>
        <div className="fe-modal-body">
          <div className="fe-progress-bar">
            <div className="fe-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="fe-progress-meta">
            <span>{filesDone} / {filesTotal}</span>
            <span>{pct}%</span>
          </div>
          <div className="fe-progress-current" title={currentFile}>{currentFile || ' '}</div>
        </div>
        <div className="fe-modal-actions">
          <button className="fe-modal-btn fe-modal-btn-ghost" onClick={onCancel}>취소</button>
        </div>
      </div>
    </div>
  );
}

// ============ CredentialDialog ============

interface CredentialDialogProps extends BaseProps {
  /** e.g. "\\\\server" — shown to the user as context. */
  server: string;
  onConnect: (username: string, password: string) => Promise<void>;
}

export function CredentialDialog({ server, onConnect, onCancel }: CredentialDialogProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);

  useEscape(onCancel);
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel);

  async function handleConnect() {
    setConnecting(true);
    setErrorMsg(null);
    try {
      await onConnect(username, password);
    } catch (err) {
      setErrorMsg(String(err));
      setConnecting(false);
    }
  }

  return (
    <div className="fe-modal-backdrop" onKeyDown={trapKeys} onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div ref={panel} className="fe-modal fe-credential" role="dialog" aria-modal="true" aria-label="네트워크 자격 증명" tabIndex={-1}>
        <div className="fe-modal-title">네트워크 자격 증명</div>
        <div className="fe-modal-body">
          <div className="fe-cred-server">
            <span className="fe-cred-server-label">서버</span>
            <span className="fe-cred-server-name">{server}</span>
          </div>
          <div className="fe-cred-field">
            <label className="fe-cred-label">사용자 이름</label>
            <input
              ref={usernameRef}
              data-autofocus
              className="fe-cred-input"
              type="text"
              value={username}
              onChange={e => setUsername(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !(e.nativeEvent as { isComposing?: boolean }).isComposing) handleConnect(); }}
              autoComplete="username"
              disabled={connecting}
            />
          </div>
          <div className="fe-cred-field">
            <label className="fe-cred-label">암호</label>
            <input
              className="fe-cred-input"
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !(e.nativeEvent as { isComposing?: boolean }).isComposing) handleConnect(); }}
              autoComplete="current-password"
              disabled={connecting}
            />
          </div>
          {errorMsg && <div className="fe-cred-error">{errorMsg}</div>}
        </div>
        <div className="fe-modal-actions">
          <button className="fe-modal-btn" onClick={onCancel} disabled={connecting}>취소</button>
          <button
            className="fe-modal-btn fe-modal-btn-primary"
            onClick={handleConnect}
            disabled={connecting}
          >
            {connecting ? '연결 중…' : '연결'}
          </button>
        </div>
      </div>
    </div>
  );
}
