/** Comparison key for Windows filesystem paths; never use it as an IO path.
 * Preserve UNC leading separators, and ignore separator style, trailing
 * separators and case. Dot segments and symbolic links are not resolved.
 */
export function normalizeWindowsPath(path: string): string {
  return path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

export function sameWindowsPath(a: string, b: string): boolean {
  return normalizeWindowsPath(a) === normalizeWindowsPath(b);
}
