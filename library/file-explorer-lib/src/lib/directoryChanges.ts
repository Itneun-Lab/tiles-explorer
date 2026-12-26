import { normalizeWindowsPath, sameWindowsPath } from '../../../file-domain/path';
import type { FileEntry } from '../types';

export interface RenameChange { oldPath: string; newPath: string }
export function rebaseDirectoryCache(cache: Map<string, FileEntry[]>, change: RenameChange): Map<string, FileEntry[]> {
  let moved: FileEntry | undefined;
  const result = new Map([...cache].map(([path, entries]) => {
    const parent = renamedPath(path, change);
    const next = entries.map(entry => {
      if (sameWindowsPath(entry.path, change.oldPath)) moved = entry;
      const path = renamedPath(entry.path, change);
      return path === entry.path ? entry : {...entry, path,
        name: sameWindowsPath(entry.path, change.oldPath) ? path.split(/[/\\]/).pop()! : entry.name};
    }).filter(entry => sameWindowsPath(entry.path.replace(/[/\\][^/\\]+$/, ''), parent));
    return [parent, next];
  }));
  const destination = change.newPath.replace(/[/\\][^/\\]+$/, '');
  const key = [...result.keys()].find(path => sameWindowsPath(path, destination));
  if (moved && key !== undefined) {
    const entries = result.get(key)!;
    if (!entries.some(entry => sameWindowsPath(entry.path, change.newPath))) {
      result.set(key, [...entries, {...moved, path: change.newPath, name: change.newPath.split(/[/\\]/).pop()!}]);
    }
  }
  return result;
}
const listeners = new Set<(change: RenameChange) => void>();
interface DirectoryListing { path: string; entries: FileEntry[] }
const directoryListeners = new Set<(listing: DirectoryListing) => void>();
const reads = new Set<{ id: number; path: string; dirty: boolean }>();
let latestReads = new Map<string, number>();
let nextRead = 0;

export function subscribeDirectoryListings(listener: (listing: DirectoryListing) => void): () => void {
  directoryListeners.add(listener);
  return () => { directoryListeners.delete(listener); };
}

/** Notify caches from existing IO, retry changed paths, and never publish an
 * older response over a newer read of the same directory. */
export async function observeDirectoryRead(path: string, reader: (path: string) => Promise<FileEntry[]>): Promise<DirectoryListing> {
  const read = { id: ++nextRead, path, dirty: false };
  reads.add(read);
  latestReads.set(normalizeWindowsPath(path), read.id);
  const publish = (entries: FileEntry[]) => {
    if (latestReads.get(normalizeWindowsPath(read.path)) !== read.id) return;
    for (const listener of directoryListeners) {
      try { listener({ path: read.path, entries }); } catch (error) { console.error('Directory observer failed:', error); }
    }
  };
  try {
    for (;;) {
      read.dirty = false;
      const requested = read.path;
      try {
        const entries = await reader(requested);
        if (read.dirty || read.path !== requested) continue;
        publish(entries);
        return { path: read.path, entries };
      } catch (error) {
        if (read.dirty || read.path !== requested) continue;
        publish([]);
        throw error;
      }
    }
  } finally {
    reads.delete(read);
    const active = new Set([...reads].map(item => normalizeWindowsPath(item.path)));
    for (const key of latestReads.keys()) if (!active.has(key)) latestReads.delete(key);
  }
}

export function subscribeRenames(listener: (change: RenameChange) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function publishRename(change: RenameChange): void {
  const parent = change.oldPath.replace(/[/\\][^/\\]+$/, '');
  const destination = change.newPath.replace(/[/\\][^/\\]+$/, '');
  for (const read of reads) {
    const next = renamedPath(read.path, change);
    if (next !== read.path || sameWindowsPath(read.path, parent) || sameWindowsPath(read.path, destination)) read.dirty = true;
    read.path = next;
  }
  const migrated = new Map<string, number>();
  for (const [path, version] of latestReads) {
    const key = normalizeWindowsPath(renamedPath(path, change));
    migrated.set(key, Math.max(version, migrated.get(key) ?? 0));
  }
  latestReads = migrated;
  for (const listener of listeners) {
    try { listener(change); } catch (error) { console.error('Rename observer failed:', error); }
  }
}

/** Preserve descendant spelling when a renamed folder owns the current path. */
export function renamedPath(path: string, change: RenameChange): string {
  const key = normalizeWindowsPath(path);
  const oldKey = normalizeWindowsPath(change.oldPath);
  if (key === oldKey) return change.newPath;
  if (!key.startsWith(oldKey + '\\')) return path;
  const original = path.replace(/\//g, '\\').replace(/\\+$/, '');
  return change.newPath.replace(/[/\\]+$/, '') + original.slice(oldKey.length);
}
