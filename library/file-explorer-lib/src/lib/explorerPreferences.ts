import { useSyncExternalStore } from 'react';
import { normalizeWindowsPath } from '../../../file-domain/path';

export type TreeSection = 'favorites' | 'drives' | 'cloud' | 'network';
export interface ExplorerPreferences {
  density: 'normal' | 'compact';
  /** 'tree': folder tree on the left. 'compact': no tree, a row of location buttons above the list. */
  navigation: 'tree' | 'compact';
  breadcrumbHover: boolean;
  showExtensions: boolean;
  /** Hidden files and folders, in every explorer (Ctrl+H). */
  showHidden: boolean;
  collapsedSections: TreeSection[];
  hiddenSections: TreeSection[];
  pinned: { path: string; name: string }[];
  hiddenFavorites: string[];
}
const key = 'tiles-explorer:explorerPreferences';
const sections: TreeSection[] = ['favorites', 'drives', 'cloud', 'network'];
const defaults: ExplorerPreferences = { density: 'normal', navigation: 'tree', breadcrumbHover: true, showExtensions: true, showHidden: false, collapsedSections: [], hiddenSections: [], pinned: [], hiddenFavorites: [] };
/** Before this was a shared preference each explorer kept it in its view preferences. */
function legacyShowHidden(): boolean {
  try { return JSON.parse(localStorage.getItem('fe.viewPrefs') || '{}').showHiddenFiles === true; } catch { return false; }
}
function read(): ExplorerPreferences {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '{}');
    const validSections = (values: unknown) => Array.isArray(values) ? sections.filter(value => values.includes(value)) : [];
    const seen = new Set<string>();
    const pinned = (Array.isArray(raw.pinned) ? raw.pinned : []).filter((item: unknown): item is {path:string;name:string} => {
      if (!item || typeof item !== 'object') return false;
      const entry = item as {path?:unknown;name?:unknown};
      if (typeof entry.path !== 'string' || typeof entry.name !== 'string' || !entry.name.trim() || !/^(?:[a-z]:[/\\]|\\\\[^\\]+\\)/i.test(entry.path)) return false;
      const path = normalizeWindowsPath(entry.path);
      if (seen.has(path)) return false;
      seen.add(path); return true;
    }).slice(0, 100);
    const hiddenFavorites = [...new Set<string>((Array.isArray(raw.hiddenFavorites) ? raw.hiddenFavorites : [])
      .filter((path: unknown): path is string => typeof path === 'string' && /^(?:[a-z]:[/\\]|\\\\[^\\]+\\)/i.test(path))
      .map((path: string) => normalizeWindowsPath(path)))].slice(0, 100);
    return { density: raw.density === 'compact' ? 'compact' : 'normal', navigation: raw.navigation === 'compact' ? 'compact' : 'tree', breadcrumbHover: raw.breadcrumbHover !== false, showExtensions: raw.showExtensions !== false,
      showHidden: typeof raw.showHidden === 'boolean' ? raw.showHidden : legacyShowHidden(),
      collapsedSections: validSections(raw.collapsedSections), hiddenSections: validSections(raw.hiddenSections), pinned, hiddenFavorites };
  } catch { return { ...defaults }; }
}
let snapshot = read();
export const getExplorerPreferences = () => snapshot;
const listeners = new Set<() => void>();
export function updateExplorerPreferences(update: Partial<ExplorerPreferences>): void {
  snapshot = { ...snapshot, ...update };
  try { localStorage.setItem(key, JSON.stringify(snapshot)); } catch {}
  listeners.forEach(listener => listener());
}
export function pinFolder(path: string): void {
  if (!/^(?:[a-z]:[/\\]|\\\\[^\\]+\\)/i.test(path)) return;
  const normalized = normalizeWindowsPath(path);
  updateExplorerPreferences({
    pinned: snapshot.pinned.some(item => normalizeWindowsPath(item.path) === normalized) ? snapshot.pinned
      : [...snapshot.pinned, {path, name: path.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || path}].slice(-100),
    hiddenFavorites: snapshot.hiddenFavorites.filter(item => item !== normalized),
    hiddenSections: snapshot.hiddenSections.filter(section => section !== 'favorites'),
  });
}
export function unpinFolder(path: string): void {
  updateExplorerPreferences({ pinned: snapshot.pinned.filter(item => normalizeWindowsPath(item.path) !== normalizeWindowsPath(path)) });
}
/** Show a favorite again that was hidden in the app (e.g. re-pinned in Windows Quick Access). */
export function unhideFavoriteFolder(path: string): void {
  const normalized = normalizeWindowsPath(path);
  if (!snapshot.hiddenFavorites.includes(normalized) && !snapshot.hiddenSections.includes('favorites')) return;
  updateExplorerPreferences({
    hiddenFavorites: snapshot.hiddenFavorites.filter(item => item !== normalized),
    hiddenSections: snapshot.hiddenSections.filter(section => section !== 'favorites'),
  });
}
/** Remove only the navigation shortcut, never the underlying folder. */
export function removeFavoriteFolder(path: string): void {
  if (!/^(?:[a-z]:[/\\]|\\\\[^\\]+\\)/i.test(path)) return;
  const normalized = normalizeWindowsPath(path);
  updateExplorerPreferences({
    pinned: snapshot.pinned.filter(item => normalizeWindowsPath(item.path) !== normalized),
    hiddenFavorites: [...new Set([...snapshot.hiddenFavorites, normalized])].slice(-100),
  });
}
export function restoreDefaultFavorites(): void {
  updateExplorerPreferences({ hiddenFavorites: [],
    hiddenSections: snapshot.hiddenSections.filter(section => section !== 'favorites'),
    });
}
export function useExplorerPreferences(): ExplorerPreferences {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => snapshot);
}
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  if (event.key === key || event.key === null) { snapshot = read(); listeners.forEach(listener => listener()); }
});
