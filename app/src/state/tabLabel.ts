import type { Tab } from "./app";

export const normalizedTabName = (name: string) => name.trim().normalize('NFC').toLowerCase();
export function hasTabName(tabs: Tab[], name: string, exceptId?: string): boolean {
  const key = normalizedTabName(name);
  return tabs.some(tab => tab.id !== exceptId &&
    (normalizedTabName(tab.name) === key || normalizedTabName(tabLabel(tab)) === key));
}
export function availableTabName(tabs: Tab[], name: string): string {
  const base = name.trim() || '탭';
  let candidate = base;
  for (let number = 2; hasTabName(tabs, candidate); ++number) candidate = `${base} (${number})`;
  return candidate;
}

/** Old placeholder names remain automatic; explicit user names always win. */
export function tabLabel(tab: Tab): string {
  if (tab.renamed || (tab.renamed !== false && !/^탭\s*\d+$/.test(tab.name))) return tab.name;
  const folder = tab.layout.panes.find(p => p.type === "folder" && p.path);
  if (folder) {
    const path = folder.path.replace(/[\\/]+$/, "");
    return path.split(/[\\/]/).pop() || "내 PC";
  }
  const viewer = tab.layout.panes.find(p => p.type === "view" && p.path);
  if (viewer) return viewer.path.split(/[\\/]/).pop() || tab.name;
  return tab.name;
}
