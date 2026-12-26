/** A draft is committed once on Enter/blur; empty/invalid input restores the current page. */
export function committedPage(text: string, count: number, current: number): number {
  if (!/^\d+$/.test(text.trim()) || count <= 0) return current;
  const value = Number(text);
  return Number.isSafeInteger(value) ? Math.max(0, Math.min(count - 1, value - 1)) : current;
}
