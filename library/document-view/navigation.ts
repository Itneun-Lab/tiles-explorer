/** Scroll offsets are CSS pixels; DOMRects include ancestor CSS zoom. */
export function scrollPageIntoView(container: HTMLElement, page: HTMLElement): void {
  const box = container.getBoundingClientRect();
  const scale = container.offsetHeight ? box.height / container.offsetHeight : 1;
  if (!scale) return;
  const padding = parseFloat(getComputedStyle(container).paddingTop) || 0;
  const delta = (page.getBoundingClientRect().top - box.top) / scale;
  container.scrollTo({
    top: container.scrollTop + delta - container.clientTop - padding,
    // Navigation is atomic: no intermediate page may overwrite the target.
    behavior: "instant",
  });
}

/** The page the viewer is "on": the first page shown in full, or else the one filling most of the
 *  viewport (gaps between pages do not count). A pane tall enough for several whole pages used to
 *  report the middle one; zooming then realigned that page to the top and the document crept forward.
 *  `preferred` is the page just navigated to: it wins while it is shown in full, so the last pages of
 *  a document can be reached with the page buttons even though they cannot be scrolled to the top. */
export function visiblePageIndex(container: HTMLElement, pages: HTMLElement[], preferred = -1): number {
  const box = container.getBoundingClientRect();
  const scale = container.offsetHeight ? box.height / container.offsetHeight : 1;
  const top = box.top + container.clientTop * scale;
  const bottom = top + container.clientHeight * scale;
  let best = -1, bestVisible = 0, firstFull = -1, preferredFull = false;
  pages.forEach((page, index) => {
    const rect = page.getBoundingClientRect();
    const visible = Math.max(0, Math.min(rect.bottom, bottom) - Math.max(rect.top, top));
    if (visible <= 0) return;
    if (visible >= rect.bottom - rect.top - 0.5) {
      if (firstFull < 0) firstFull = index;
      if (index === preferred) preferredFull = true;
    }
    if (visible > bestVisible + 0.5) { best = index; bestVisible = visible; }
  });
  if (preferredFull) return preferred;
  return firstFull >= 0 ? firstFull : best;
}
