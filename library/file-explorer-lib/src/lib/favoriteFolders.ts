import { sameWindowsPath, normalizeWindowsPath } from '../../../file-domain/path';
import type { SpecialFolder } from '../types';

/** Favorites shown by the tree and by the compact location bar: Windows Quick Access pins (the built-in
 *  known folders when Quick Access can't be read), then app-only pins, minus the ones hidden in the app.
 *  Known folders keep their own icon (kind) when pinned in Quick Access. */
export function favoriteFolderList(
  quickAccess: SpecialFolder[] | null,
  specialFolders: SpecialFolder[],
  pinned: { path: string; name: string }[],
  hiddenFavorites: string[],
): SpecialFolder[] {
  const base = quickAccess?.map(folder => ({ ...folder,
    kind: specialFolders.find(special => sameWindowsPath(special.path, folder.path))?.kind ?? folder.kind })) ?? specialFolders;
  return [...base, ...pinned
    .filter(item => !base.some(folder => sameWindowsPath(item.path, folder.path)))
    .map(item => ({ ...item, kind: 'folder' }))]
    .filter(item => !hiddenFavorites.includes(normalizeWindowsPath(item.path)));
}
