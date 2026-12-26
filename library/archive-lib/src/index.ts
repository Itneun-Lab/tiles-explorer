export { default as ArchiveViewer } from "./components/ArchiveViewer";
export type { ArchiveViewerProps, Theme } from "./components/ArchiveViewer";
export { default as ArchiveFileViewer, setWorkerUrl as setArchiveWorkerUrl } from "./components/ArchiveFileViewer";
export type { ArchiveFileViewerProps } from "./components/ArchiveFileViewer";
// Side-effect CSS for the new file viewer. Existing ArchiveViewer keeps
// its standalone-app CSS path unchanged.
import "./archive-file.css";
