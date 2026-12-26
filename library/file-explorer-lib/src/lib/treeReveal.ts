import { normalizeWindowsPath } from '../../../file-domain/path';

/** Favorites are navigation shortcuts; browsing them must not unfold drive mirrors. */
export function isFavoriteTreePath(path: string, favorites: readonly { path: string }[]): boolean {
  const current = normalizeWindowsPath(path);
  return favorites.some(favorite => {
    const root = normalizeWindowsPath(favorite.path);
    return root !== '' && (current === root || current.startsWith(root + '\\'));
  });
}
