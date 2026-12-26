import { getCurrentWindow } from "@tauri-apps/api/window";

export default function TitleBar({ title }: { title?: string }) {
  const win = getCurrentWindow();
  return (
    <div className="ar-titlebar">
      <span className="ar-titlebar-title">{title ?? "압축 파일 뷰어"}</span>
      <div className="ar-titlebar-controls">
        <button className="ar-titlebar-btn" onClick={() => win.minimize()}>
          <svg width="10" height="1"><rect width="10" height="1" fill="currentColor"/></svg>
        </button>
        <button className="ar-titlebar-btn" onClick={() => win.toggleMaximize()}>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" strokeWidth="1"/>
          </svg>
        </button>
        <button className="ar-titlebar-btn ar-close" onClick={() => win.close()}>
          <svg width="10" height="10" viewBox="0 0 10 10">
            <line x1="0" y1="0" x2="10" y2="10" stroke="currentColor" strokeWidth="1.2"/>
            <line x1="10" y1="0" x2="0" y2="10" stroke="currentColor" strokeWidth="1.2"/>
          </svg>
        </button>
      </div>
    </div>
  );
}
