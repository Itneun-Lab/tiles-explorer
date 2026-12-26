export interface VideoEntry {
  path: string;
  name: string;
  size: number;
  modifiedMs: number;
  ext: string;
}

export type ViewMode = "grid" | "player";
export type Theme = "dark" | "light" | "ink" | "sumuk" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";
