import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { invoke, isTauri } from "@tauri-apps/api/core";
import DocumentWindow, { type ViewerLaunch } from "./components/DocumentWindow";
import { installDiagnostics } from "./diagnostics";
// 공유 inkgreen 테마 토큰(:root --w-*)을 제공하므로 항상 eager 로 로드한다.
import "file-explorer-lib/styles.css";
// 뷰어/터미널 lib CSS 는 해당 패널이 lazy 로드될 때 함께 로드된다(ViewPane/CmdPane).
// 이로써 초기 렌더-블로킹 CSS(~109KB)를 첫 페인트에서 제거한다.
import "./App.css";

// Errors, warnings and freezes go to the diagnostic log (logs\diagnostic.log under the app data).
installDiagnostics();
document.addEventListener("contextmenu", (e) => e.preventDefault());
// Includes dialogs portalled outside .app-shell; standalone libraries are unaffected.
document.documentElement.dataset.uiVersion = '2';

// Startup timeline marks (read by scripts/perf-native.mjs; cheap, and kept in the buffer).
performance.mark("app:script");

async function bootstrap() {
  const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
  try {
    const launch = isTauri() ? await invoke<ViewerLaunch | null>("viewer_launch_context") : null;
    root.render(<React.StrictMode>{launch ? <DocumentWindow launch={launch} /> : <App />}</React.StrictMode>);
  } catch (error) {
    root.render(<div className="view-text-error">초기화 실패: {String(error)}</div>);
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.getElementById("app-loading")?.remove();
    performance.mark("app:first-frame");
  }));
}
void bootstrap();
