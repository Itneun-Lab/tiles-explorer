// Pure page geometry (no imports): the regression suite loads this file directly.

export interface PageSize { width: number; height: number }

/** Gap in px between pages. It does not scale with the zoom. */
export const PAGE_GAP = 16;

/** Sum of the page heights before each page, at zoom 1 (one more entry than pages). */
export function pageTops(sizes: readonly PageSize[]): number[] {
  const tops = [0];
  for (const size of sizes) tops.push(tops[tops.length - 1] + size.height);
  return tops;
}

/** Height of one page slot in the scroll area: the zoomed page plus the gap below it. */
export function slotHeight(size: PageSize, zoom: number): number {
  return size.height * zoom + PAGE_GAP;
}

/** Scroll offset of a page's top edge; equals the sum of the slot heights before it. */
export function pageOffset(tops: readonly number[], index: number, zoom: number): number {
  const page = Math.max(0, Math.min(tops.length - 1, index));
  return tops[page] * zoom + page * PAGE_GAP;
}

/** Widest page, for the horizontal scroll extent. */
export function widestPage(sizes: readonly PageSize[]): number {
  return sizes.reduce((widest, size) => Math.max(widest, size.width), 0);
}

/** Zoom that fits one page to the pane's width, or to the whole pane for "page". */
export function fitZoom(page: PageSize, room: PageSize, mode: "width" | "page"): number {
  let zoom = Math.max(64, room.width - PAGE_GAP) / page.width;
  if (mode === "page") zoom = Math.min(zoom, Math.max(64, room.height - PAGE_GAP) / page.height);
  if (!Number.isFinite(zoom) || zoom <= 0) return 0;
  return Math.max(0.01, Math.min(3, Math.floor(zoom * 1000) / 1000));
}

/** Per-page sizes: the renderer reports each page; pages equal to the first keep its exact size. */
export function resolvePageSizes(reported: readonly (PageSize | null)[], first: PageSize): PageSize[] {
  const base = reported[0];
  return reported.map((size) => {
    if (!size || !(size.width > 0) || !(size.height > 0)) return first;
    if (base && Math.abs(size.width - base.width) < 0.5 && Math.abs(size.height - base.height) < 0.5) return first;
    return size;
  });
}
