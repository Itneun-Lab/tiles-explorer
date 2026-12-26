import { useCallback, useEffect, useState } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import InfoDialog from "./InfoDialog";
import { CREDITS } from "../state/credits";

interface Props {
  /** 명령어 도움말 팝업 토글. 앱 전체에서 단일 진입점이다. */
  onToggleHelp?: () => void;
  helpActive?: boolean;
  actions?: ReactNode;
  onOpenPalette?: () => void;
  onToggleSettings?: () => void;
  settingsActive?: boolean;
}

export default function TitleBar({ onToggleHelp, helpActive, actions, onOpenPalette, onToggleSettings, settingsActive }: Props) {
  const win = getCurrentWindow();
  const [infoOpen, setInfoOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [version, setVersion] = useState<string>();
  useEffect(() => {
    if (isTauri()) getVersion().then(setVersion, () => {});
  }, []);
  const syncMaximized = useCallback(() => {
    if (!isTauri()) return;
    getCurrentWindow().isMaximized().then(setMaximized, () => {});
  }, []);
  useEffect(() => {
    // Browser QA hosts mock IPC without the isTauri flag and reject unknown commands.
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    syncMaximized();
    // Covers the button, drag-region double-click and OS snapping alike.
    getCurrentWindow().onResized(syncMaximized).then(stop => {
      if (disposed) stop(); else unlisten = stop;
    }, () => {});
    return () => { disposed = true; unlisten?.(); };
  }, [syncMaximized]);
  const maximizeLabel = maximized ? "이전 크기로 복원" : "최대화 / 복원";
  // A window button must not take keyboard focus from the pane. The window came back (tray, taskbar) with
  // focus still on the button, so the next Enter hid or minimized it again and typing went nowhere
  // (seen in the test VM with real keys). Mouse clicks still work; the buttons stay reachable with Tab.
  const keepFocus = (event: ReactMouseEvent) => event.preventDefault();
  return (
    <>
      <div className="titlebar" data-tauri-drag-region>
        <div className="app-name" data-tauri-drag-region>
          <svg className="app-brand-mark" width="18" height="18" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><rect x="1" y="1" width="8" height="18" rx="1.8"/><rect x="11" y="1" width="8" height="11" rx="1.8" opacity=".62"/><rect x="11" y="14" width="8" height="5" rx="1.8"/></svg>
          <span>tiles explorer</span>{version && <span className="app-version-label">{version}</span>}
        </div>
        <div className="spacer" data-tauri-drag-region />
        {onOpenPalette && <button className="title-command-search" title="명령 검색 (Ctrl+Shift+P)" aria-label="명령 검색" onClick={onOpenPalette}>
          <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4"/></svg>
          <span>명령 검색</span><kbd>Ctrl+Shift+P</kbd>
        </button>}
        <div className="spacer" data-tauri-drag-region />
        <div className="win-ctl">
          {actions}
          {onToggleSettings && (
            <button
              className={`win-btn title-settings-btn${settingsActive ? " active" : ""}`}
              onClick={onToggleSettings}
              title="설정"
              aria-label="설정" aria-pressed={!!settingsActive}
            >
              {/* 톱니바퀴 모양. 예전 원+빛살 아이콘은 해(라이트 테마 전환)처럼 보였다. */}
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true"><path d="M8.32 3.72 L8.58 1.52 A8.6 8.6 0 0 1 11.42 1.52 L11.68 3.72 A6.5 6.5 0 0 1 13.25 4.37 L14.99 3.00 A8.6 8.6 0 0 1 17.00 5.01 L15.63 6.75 A6.5 6.5 0 0 1 16.28 8.32 L18.48 8.58 A8.6 8.6 0 0 1 18.48 11.42 L16.28 11.68 A6.5 6.5 0 0 1 15.63 13.25 L17.00 14.99 A8.6 8.6 0 0 1 14.99 17.00 L13.25 15.63 A6.5 6.5 0 0 1 11.68 16.28 L11.42 18.48 A8.6 8.6 0 0 1 8.58 18.48 L8.32 16.28 A6.5 6.5 0 0 1 6.75 15.63 L5.01 17.00 A8.6 8.6 0 0 1 3.00 14.99 L4.37 13.25 A6.5 6.5 0 0 1 3.72 11.68 L1.52 11.42 A8.6 8.6 0 0 1 1.52 8.58 L3.72 8.32 A6.5 6.5 0 0 1 4.37 6.75 L3.00 5.01 A8.6 8.6 0 0 1 5.01 3.00 L6.75 4.37 A6.5 6.5 0 0 1 8.32 3.72Z"/><circle cx="10" cy="10" r="2.6"/></svg>
            </button>
          )}
          {onToggleHelp && (
            <button
              className={`win-btn help${helpActive ? " active" : ""}`}
              onClick={onToggleHelp}
              title="명령어 도움말 (F1)"
              aria-label="명령어 도움말" aria-pressed={!!helpActive}
            >
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M7.8 7a2.2 2.2 0 0 1 4.4 0c0 2-2.2 2-2.2 4"/><circle cx="10" cy="14" r=".65" fill="currentColor" stroke="none"/></svg>
            </button>
          )}
          <button
            className="win-btn info"
            onClick={() => setInfoOpen(true)}
            title="라이브러리 정보"
            aria-label="라이브러리 정보"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.3" />
              <circle cx="8" cy="4.5" r="0.85" fill="currentColor" />
              <line x1="8" y1="7" x2="8" y2="12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
          <button className="win-btn" title="최소화" aria-label="최소화" onMouseDown={keepFocus} onClick={() => win.minimize()}><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" stroke="currentColor"/></svg></button>
          <button className="win-btn" title={maximizeLabel} aria-label={maximizeLabel} onMouseDown={keepFocus} onClick={() => { void Promise.resolve(win.toggleMaximize()).then(syncMaximized, () => {}); }}>
            {maximized
              ? <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="3.5" y="5.5" width="7" height="7" stroke="currentColor"/><path d="M5.5 5.5v-2h7v7h-2" stroke="currentColor"/></svg>
              : <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" stroke="currentColor"/></svg>}
          </button>
          <button className="win-btn close" title="닫기" aria-label="닫기" onMouseDown={keepFocus} onClick={() => win.close()}><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" stroke="currentColor"/></svg></button>
        </div>
      </div>
      <InfoDialog open={infoOpen} onClose={() => setInfoOpen(false)} credits={CREDITS} appVersion={version} />
    </>
  );
}
