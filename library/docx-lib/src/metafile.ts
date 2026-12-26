// Windows metafile pictures (EMF, WMF) inside a document.
//
// Pasted objects (a PowerPoint slide, a Visio drawing), older clip art and many charts are stored as
// metafiles. The web view cannot decode them, so they showed as an empty frame. The app can draw them
// with Windows itself (`metafile_to_png` in app/src-tauri/src/metafile.rs): each metafile picture is
// sent there and replaced by the PNG that comes back. Outside the app (tests, a plain browser) the
// call fails and the picture stays as it was.

/** Sends bytes to the app and gets bytes back; `width` is the bitmap width wanted, in pixels. */
export type MetafileConverter = (bytes: Uint8Array, width: number) => Promise<ArrayBuffer | Uint8Array>;

/** True for EMF and WMF data (with or without the "placeable" header), by signature. */
export function isMetafile(bytes: Uint8Array): boolean {
  if (bytes.length >= 44 && bytes[0] === 1 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0
    && bytes[40] === 0x20 && bytes[41] === 0x45 && bytes[42] === 0x4d && bytes[43] === 0x46) return true;
  if (bytes.length >= 22 && bytes[0] === 0xd7 && bytes[1] === 0xcd && bytes[2] === 0xc6 && bytes[3] === 0x9a) return true;
  return bytes.length >= 18 && (bytes[0] === 1 || bytes[0] === 2) && bytes[1] === 0 && bytes[2] === 9 && bytes[3] === 0
    && bytes[4] === 0 && (bytes[5] === 1 || bytes[5] === 3);
}

/** Bitmap width to ask for: twice the width on screen, so the picture stays sharp when zoomed in. */
export function bitmapWidth(cssWidth: number): number {
  return cssWidth > 0 ? Math.min(4096, Math.max(64, Math.round(cssWidth * 2))) : 0;
}

const PICTURES = 'img[src^="blob:"], image[href^="blob:"]';

function sourceOf(picture: Element): string {
  return (picture instanceof HTMLImageElement ? picture.getAttribute("src") : picture.getAttribute("href")) ?? "";
}

/** Replace every metafile picture under `host` by a PNG. Returns the object URLs it made, for the
 *  caller to revoke when the document goes away. Pictures that cannot be converted are left alone. */
export async function convertMetafiles(host: HTMLElement, convert: MetafileConverter, stillWanted: () => boolean = () => true): Promise<string[]> {
  const made: string[] = [];
  // docx-preview draws DrawingML pictures as <img> and legacy ones (VML, pasted objects) as <svg><image>.
  // One conversion per source: the same picture is often in a header on every page.
  const widths = new Map<string, number>();
  for (const picture of host.querySelectorAll(PICTURES)) {
    const source = sourceOf(picture);
    widths.set(source, Math.max(widths.get(source) ?? 0, picture.getBoundingClientRect().width));
  }
  const converted = new Map<string, string>();
  await Promise.all(Array.from(widths, async ([source, width]) => {
    try {
      const blob = await (await fetch(source)).blob();
      // Only the signature is read first; other pictures (often megabytes of screenshots) are not copied.
      if (!isMetafile(new Uint8Array(await blob.slice(0, 44).arrayBuffer()))) return;
      const png = await convert(new Uint8Array(await blob.arrayBuffer()), bitmapWidth(width));
      const url = URL.createObjectURL(new Blob([png as BlobPart], { type: "image/png" }));
      made.push(url);
      converted.set(source, url);
    } catch {
      // Not in the app, or a picture Windows cannot draw: the frame stays.
    }
  }));
  if (!converted.size || !stillWanted()) return made;
  // Look again: pages may have been divided meanwhile, which copies headers and their pictures.
  for (const picture of host.querySelectorAll(PICTURES)) {
    const url = converted.get(sourceOf(picture));
    if (!url) continue;
    if (picture instanceof HTMLImageElement) picture.src = url;
    else picture.setAttribute("href", url);
  }
  return made;
}

/** Release the object URLs a drawn document refers to: pictures (`<img>`, SVG `<image>`) and the
 *  embedded fonts in the generated style sheets. Call when the document is taken off the page. */
export function releaseObjectUrls(...roots: Element[]): number {
  const urls = new Set<string>();
  for (const root of roots) {
    for (const picture of root.querySelectorAll(PICTURES)) urls.add(sourceOf(picture));
    for (const sheet of root.querySelectorAll("style")) for (const match of (sheet.textContent ?? "").matchAll(/blob:[^"')\s]+/g)) urls.add(match[0]);
  }
  for (const url of urls) URL.revokeObjectURL(url);
  return urls.size;
}
