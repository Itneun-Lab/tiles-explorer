// Data files pdf.js loads on demand, shipped with the app instead of fetched from a CDN.
//
// A PDF whose CJK font is not embedded names a predefined Adobe CMap ("UniKS-UCS2-H", "KSCms-UHC-H", …)
// that maps its character codes to glyphs. Without those files pdf.js drops the text: Korean lines
// came out blank. `import.meta.glob` makes every file an asset of whatever Vite app uses this library
// (dev: served from this library's node_modules; build: copied into the app's assets), so there is
// no path to configure in the host. pdf.js asks for a file by name through the factories below.
// `no-inline` keeps the small files as files too: inlined as base64 they would add ~120 kB to the
// viewer's script for data most documents never ask for.

// @ts-expect-error — `import.meta.glob` is Vite-only; this lib does not pull in vite/client types
const cMapFiles: Record<string, string> = import.meta.glob("../node_modules/pdfjs-dist/cmaps/*.bcmap", { query: "?url&no-inline", import: "default", eager: true, exhaustive: true });
// With system fonts in use pdf.js only ever asks for these two (Symbol and ZapfDingbats have no reliable system match).
// @ts-expect-error — as above
const fontFiles: Record<string, string> = import.meta.glob("../node_modules/pdfjs-dist/standard_fonts/Foxit{Symbol,Dingbats}.pfb", { query: "?url&no-inline", import: "default", eager: true, exhaustive: true });

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const cMapUrls = new Map(Object.entries(cMapFiles).map(([path, url]) => [baseName(path).replace(/\.bcmap$/, ""), url]));
const fontUrls = new Map(Object.entries(fontFiles).map(([path, url]) => [baseName(path), url]));

async function readBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** How many CMaps are bundled (the regression checks that the set is complete). */
export const bundledCMapCount = cMapUrls.size;

/** `CMapReaderFactory` for pdf.js `getDocument`: predefined CMaps from the bundled files. */
export class BundledCMapReaderFactory {
  constructor(_options?: unknown) { /* pdf.js passes its `cMapUrl`; the bundled files need none */ }
  async fetch({ name }: { name: string }): Promise<{ cMapData: Uint8Array; isCompressed: boolean }> {
    const url = cMapUrls.get(name);
    if (!url) throw new Error(`CMap is not bundled: ${name}`);
    return { cMapData: await readBytes(url), isCompressed: true };
  }
}

/** `StandardFontDataFactory` for pdf.js `getDocument`: the standard fonts that have no system match. */
export class BundledStandardFontDataFactory {
  constructor(_options?: unknown) { /* see above */ }
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const url = fontUrls.get(filename);
    if (!url) throw new Error(`Standard font is not bundled: ${filename}`);
    return readBytes(url);
  }
}
