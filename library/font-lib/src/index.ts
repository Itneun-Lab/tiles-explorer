export { default as FontBrowser } from "./components/FontBrowser";
export type { FontBrowserProps, Theme } from "./components/FontBrowser";
export { default as FontFileViewer } from "./components/FontFileViewer";
export type { FontFileViewerProps } from "./components/FontFileViewer";
// Side-effect import so hosts that consume font-lib via the package entry
// get the FontFileViewer styles without needing a separate CSS import.
import "./font-file.css";
