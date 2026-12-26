import { lazy, Suspense } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Theme } from "../state/theme";

export interface ViewerLaunch { path: string; theme: Theme; kind: "xlsx" | "sqlite"; }
const Excel = lazy(() => import("xlsx-lib").then(m => ({ default: m.XlsxViewer })));
const Database = lazy(() => import("sqlite-lib").then(m => ({ default: m.SqliteViewer })));
export default function DocumentWindow({ launch }: { launch: ViewerLaunch }) {
  const Viewer = launch.kind === "xlsx" ? Excel : Database;
  return <div className="document-window" data-theme={launch.theme}>
    <div className="view-titlebar" onMouseDown={e => { if (e.button === 0 && !(e.target as HTMLElement).closest("button")) void getCurrentWindow().startDragging(); }}>
      <span className="view-filename" title={launch.path}>{launch.path.split(/[\\/]/).pop()} · 별도 뷰어</span>
      <button className="fe-tb-btn" aria-label="최대화" onClick={() => void getCurrentWindow().toggleMaximize()}>□</button>
      <button className="fe-tb-btn" aria-label="닫기" onClick={() => void getCurrentWindow().close()}>×</button>
    </div>
    <Suspense fallback={<div className="view-text-loading">읽는 중…</div>}>
      <Viewer initialFile={launch.path} theme={launch.theme} showTitleBar={false} viewerMode />
    </Suspense>
  </div>;
}
