// Public library API — import from here when using FileExplorer in another app.
// Each instance owns its UI state; successful renames notify other explorer panes.
// Multiple instances can be mounted simultaneously.

export { default as FileExplorer } from './components/FileExplorer';
export { default as FileList } from './components/FileList';
export { default as FileTree } from './components/FileTree';
export { default as TitleBar } from './components/TitleBar';
export { default as AddressBar } from './components/AddressBar';
export { default as Toolbar } from './components/Toolbar';
export type { Theme } from './components/Toolbar';

export type { FileEntry, DriveInfo, SpecialFolder, SortField, SortDir } from './types';
export type { FileListRef } from './components/FileList';

export * from './hooks/useFileSystem';
export * from './lib/explorerPreferences';
export * from './lib/fileOperations';
export { subscribeRenames, publishRename } from './lib/directoryChanges';
export * from './lib/explorerCommands';
export { resolveDropPaths, isFileDrag, isInternalDrag } from './lib/fileDrop';
