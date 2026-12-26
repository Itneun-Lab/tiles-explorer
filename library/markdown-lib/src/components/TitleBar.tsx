import { getCurrentWindow } from "@tauri-apps/api/window";

interface Props {
  title: string;
  unsaved: boolean;
}

export default function TitleBar({ title, unsaved }: Props) {
  const win = getCurrentWindow();
  return (
    <div className="mk-titlebar">
      <span className="mk-titlebar-title">
        {unsaved ? "● " : ""}{title}
      </span>
      <div className="mk-titlebar-controls">
        <button className="mk-titlebar-btn" title="최소화" onClick={() => win.minimize()}>
          <svg width="10" height="1" viewBox="0 0 10 1"><rect width="10" height="1" fill="currentColor"/></svg>
        </button>
        <button className="mk-titlebar-btn" title="최대화" onClick={() => win.toggleMaximize()}>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" strokeWidth="1"/>
          </svg>
        </button>
        <button className="mk-titlebar-btn mk-close" title="닫기" onClick={() => win.close()}>
          <svg width="10" height="10" viewBox="0 0 10 10">
            <line x1="0" y1="0" x2="10" y2="10" stroke="currentColor" strokeWidth="1.2"/>
            <line x1="10" y1="0" x2="0" y2="10" stroke="currentColor" strokeWidth="1.2"/>
          </svg>
        </button>
      </div>
    </div>
  );
}
