// Saved IDs stay compatible. In the v2 integrated shell, ink is Slate Dark and
// githublight is Clean Light; standalone library themes retain their own tokens.
export type Theme = "sumuk" | "ink" | "light" | "githublight" | "classic-light" | "classic-dark" | "vscode-light" | "vscode-dark";

const KEY = "tiles-explorer:theme";

const VALID: readonly string[] = ["sumuk", "ink", "light", "githublight", "classic-light", "classic-dark", "vscode-light", "vscode-dark"];
// 폐기된 저장값 -> 가장 가까운 새 테마 (2026-09-10 테마 개편).
const MIGRATE: Record<string, Theme> = {
  dark: "ink",
  aurora: "ink", porcelain: "githublight",
  graphite: "ink", ash: "ink", mocha: "ink",
  nord: "ink", onedark: "ink", dracula: "ink", tokyonight: "ink", gruvbox: "ink", monokai: "ink",
  snow: "githublight", paper: "githublight", solarlight: "githublight",
};

export function loadTheme(): Theme {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw && VALID.includes(raw)) return raw as Theme;
    if (raw && Object.prototype.hasOwnProperty.call(MIGRATE, raw)) return MIGRATE[raw];
  } catch {}
  return "ink";
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
export function saveTheme(t: Theme): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEY, t);
    } catch {}
  }, 150);
}

/** Names shown in the settings dialog and the setup wizard (saved IDs stay as they are). */
export const THEME_CHOICES: readonly (readonly [Theme, string])[] = [
  ["classic-light", "기본 라이트"],
  ["classic-dark", "기본 다크"],
  ["vscode-light", "VS Code Light Modern"],
  ["vscode-dark", "VS Code Dark Modern"],
  ["sumuk", "수묵"],
  ["ink", "슬레이트 다크"],
  ["light", "옥빛"],
  ["githublight", "클린 라이트"],
];
