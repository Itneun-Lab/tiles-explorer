import { useState, useEffect } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';

export default function TitleBar() {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    win.isMaximized().then(setIsMaximized);
    const unlisten = win.onResized(async () => {
      setIsMaximized(await win.isMaximized());
    });
    return () => {
      unlisten.then(fn => fn());
    };
  }, []);

  function handleMinimize() {
    getCurrentWindow().minimize();
  }

  function handleMaximize() {
    getCurrentWindow().toggleMaximize();
  }

  function handleClose() {
    getCurrentWindow().close();
  }

  return (
    <div className="fe-titlebar">
      <div className="fe-titlebar-drag" data-tauri-drag-region>
        <span className="fe-titlebar-title" data-tauri-drag-region>File Explorer</span>
      </div>
      <div className="fe-titlebar-controls">
        <button
          className="fe-wbtn fe-wbtn-min"
          onClick={handleMinimize}
          title="최소화"
          tabIndex={-1}
        >
          <svg width="10" height="1" viewBox="0 0 10 1">
            <rect width="10" height="1" fill="currentColor" />
          </svg>
        </button>
        <button
          className="fe-wbtn fe-wbtn-max"
          onClick={handleMaximize}
          title={isMaximized ? '이전 크기로 복원' : '최대화'}
          tabIndex={-1}
        >
          {isMaximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <rect x="2" y="0" width="8" height="8" stroke="currentColor" strokeWidth="1" fill="none" />
              <rect x="0" y="2" width="8" height="8" stroke="currentColor" strokeWidth="1" fill="var(--fe-titlebar-bg)" />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" strokeWidth="1" fill="none" />
            </svg>
          )}
        </button>
        <button
          className="fe-wbtn fe-wbtn-close"
          onClick={handleClose}
          title="닫기"
          tabIndex={-1}
        >
          <svg width="10" height="10" viewBox="0 0 10 10">
            <line x1="0" y1="0" x2="10" y2="10" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            <line x1="10" y1="0" x2="0" y2="10" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}
