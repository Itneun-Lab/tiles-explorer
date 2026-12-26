// How many leading breadcrumb segments to fold into the "…" button so the rest fits.
// The current folder (the last segment) always stays; if it alone is too wide, CSS ends its name with "…".

/** Width a segment wants: an ellipsized name reports its full text width through scrollWidth. */
export function naturalWidth(segment: HTMLElement): number {
  const button = segment.querySelector<HTMLElement>('.fe-breadcrumb-btn');
  return segment.offsetWidth + (button ? Math.max(0, button.scrollWidth - button.clientWidth) : 0);
}

/**
 * @param widths    natural width of every segment, first to last
 * @param available room for segments inside the breadcrumb
 * @param moreWidth width of the "…" button, needed only once something is folded
 */
export function leadingToHide(widths: number[], available: number, moreWidth: number): number {
  let shown = widths.reduce((sum, width) => sum + width, 0);
  // Half a pixel of slack: widths are rounded, the layout is not.
  if (shown <= available + 0.5) return 0;
  let hide = 0;
  while (hide < widths.length - 1 && shown > available - moreWidth + 0.5) shown -= widths[hide++];
  return hide;
}
