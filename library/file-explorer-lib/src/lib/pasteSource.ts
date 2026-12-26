/** Which clipboard a paste should use.
 *
 *  - `app`   — the in-app clipboard (keeps cut/copy exactly as the user chose in Tiles).
 *  - `files` — the CF_HDROP paths on the Windows clipboard.
 *  - `shell` — neither: hand the Windows clipboard to the shell "paste" verb, which also
 *              handles virtual files (Remote Desktop copies carry FileGroupDescriptor/FileContents
 *              and no CF_HDROP).
 */
export type PasteSource = 'app' | 'files' | 'shell';

export interface AppClip { paths: string[]; mode: 'copy' | 'cut' }

/** What `get_clipboard_files` reported. `replaced` is true when the Windows clipboard changed after
 *  Tiles last wrote it (or tried to), i.e. something outside the in-app clipboard is newer. */
export interface OsClip { paths: string[]; cut: boolean; replaced: boolean }

/** `os` is null when the Windows clipboard could not be read; the in-app clipboard then wins. */
export function choosePasteSource(app: AppClip | null, os: OsClip | null): PasteSource {
  const hasApp = !!app && app.paths.length > 0;
  if (!os) return hasApp ? 'app' : 'shell';
  // Tiles writes every in-app copy/cut to the Windows clipboard too. While nothing else has written
  // it since, the in-app clipboard is the newest — even when that write failed and an older copy
  // from another app is still there.
  if (hasApp && !os.replaced) return 'app';
  return os.paths.length > 0 ? 'files' : 'shell';
}
