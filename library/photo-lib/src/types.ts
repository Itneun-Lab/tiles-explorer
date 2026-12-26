export interface ImageEntry {
  path: string;
  name: string;
  size: number;
  modifiedMs: number;
  width: number | null;
  height: number | null;
  isGif: boolean;
}

export type ViewMode = "grid" | "single";
export type SortBy = "name" | "size" | "modified";
export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";
