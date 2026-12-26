// Pure canvas sizing (no imports): the regression suite loads this file directly.

/** Largest canvas bitmap one page may get (2^25 px, 128 MB of RGBA); beyond it the bitmap is stretched. */
export const MAX_CANVAS_PIXELS = 33554432;

export interface CanvasPixels {
  /** Bitmap size in device pixels. */
  width: number;
  height: number;
  /** Device pixels drawn per CSS pixel (the render transform). */
  ratio: number;
  /** CSS size at which the bitmap maps onto whole device pixels. */
  cssWidth: number;
  cssHeight: number;
}

/**
 * Bitmap for a page shown at `cssWidth` x `cssHeight` CSS px where one CSS px covers `pixelRatio`
 * device px (display scaling x CSS zoom of the app around the viewer). A bitmap sized in CSS px
 * is stretched by that ratio and looks soft.
 */
export function canvasPixels(cssWidth: number, cssHeight: number, pixelRatio: number, maxPixels = MAX_CANVAS_PIXELS): CanvasPixels {
  let ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
  const area = cssWidth * cssHeight * ratio * ratio;
  const capped = area > maxPixels;
  if (capped) ratio *= Math.sqrt(maxPixels / area);
  const width = Math.max(1, Math.floor(cssWidth * ratio));
  const height = Math.max(1, Math.floor(cssHeight * ratio));
  // Under the cap the canvas is laid out at exactly width / ratio CSS px, so no resampling happens;
  // a capped bitmap fills the page box and is scaled up.
  return capped
    ? { width, height, ratio, cssWidth, cssHeight }
    : { width, height, ratio, cssWidth: width / ratio, cssHeight: height / ratio };
}

/**
 * Device pixels per CSS pixel for an element: `devicePixelRatio` times the CSS zoom applied by its
 * ancestors. `cssZoom` is the element's effective zoom when the browser reports it; otherwise the
 * zoom is taken from the drawn width against the layout width. Returns null while the element has
 * no size (a hidden tab), so the caller keeps its last value.
 */
export function devicePixelsPerCssPixel(devicePixelRatio: number, drawnWidth: number, layoutWidth: number, cssZoom?: number): number | null {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  let zoom: number;
  if (typeof cssZoom === "number" && Number.isFinite(cssZoom) && cssZoom > 0) zoom = cssZoom;
  else if (layoutWidth > 0 && drawnWidth > 0) zoom = Math.round(drawnWidth / layoutWidth * 100) / 100;
  else return null;
  return Math.round(dpr * zoom * 1000) / 1000;
}
