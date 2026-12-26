// Icon sizes of the icons view. Ctrl+wheel moves one step at a time.

/** Icon sizes in pixels, smallest to largest. The list asks for a thumbnail twice the icon size and
 *  the thumbnail cache keeps at most 512 pixels, so 256 is the largest size that stays sharp. */
export const ICON_ZOOM_STEPS: readonly number[] = [32, 40, 48, 56, 64, 72, 80, 96, 128, 160, 192, 256];

/** Thumbnail widths the list asks the cache for. Each width is made from the original photo once
 *  and kept on disk, so a width per icon size meant decoding every photo again at each zoom step
 *  (32→256: 12 widths, measured 4.3 s for eight 12-megapixel photos; with these three, 1.1 s).
 *  512 is also what the photo and video grids and the cache batch write. */
export const THUMBNAIL_WIDTHS: readonly number[] = [128, 256, 512];

/** Thumbnail width for an icon `size` pixels wide: the smallest of THUMBNAIL_WIDTHS at least twice
 *  the size (sharp on high-DPI screens); the browser scales it down to the cell. */
export function thumbnailWidth(size: number): number {
  return THUMBNAIL_WIDTHS.find(width => width >= size * 2) ?? THUMBNAIL_WIDTHS[THUMBNAIL_WIDTHS.length - 1];
}

/** Padding on each side of the grid, and the gap between icon cells. */
export const GRID_PAD = 8;
export const ICON_GAP = 4;

/** Width of one icon cell: the icon plus room for the name. */
export function iconCellWidth(size: number): number {
  return Math.max(80, size + 40);
}

/** The size to draw: the largest step up to `size` whose cell fits in a list `listWidth` pixels wide,
 *  so a cell is never cut off in a narrow pane. The smallest step when nothing fits. */
export function fittingIconSize(size: number, listWidth: number): number {
  const room = listWidth - GRID_PAD * 2 - ICON_GAP;
  let fit = ICON_ZOOM_STEPS[0];
  for (const step of ICON_ZOOM_STEPS) if (step <= size && iconCellWidth(step) <= room) fit = step;
  return fit;
}

/** One step larger (`direction` 1) or smaller (-1) than the size shown. Returns `shown` at either
 *  end, and when the larger cell would not fit in the list. */
export function stepIconZoom(shown: number, direction: 1 | -1, listWidth: number): number {
  const next = ICON_ZOOM_STEPS[ICON_ZOOM_STEPS.indexOf(fittingIconSize(shown, Infinity)) + direction];
  if (next === undefined) return shown;
  return direction > 0 && fittingIconSize(next, listWidth) !== next ? shown : next;
}
