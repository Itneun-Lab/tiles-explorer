/** Presentation only: keep full names for rename, filtering and file operations. */
export function fileDisplayName(entry: { name: string; isDir: boolean }, showExtensions = true): string {
  if (showExtensions || entry.isDir) return entry.name;
  const dot = entry.name.lastIndexOf('.');
  return dot > 0 && dot < entry.name.length - 1 ? entry.name.slice(0, dot) : entry.name;
}
