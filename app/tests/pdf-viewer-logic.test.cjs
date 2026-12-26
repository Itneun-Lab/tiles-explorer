const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadPure } = require('./helpers/hookFixture.cjs');

const { canvasPixels, devicePixelsPerCssPixel, MAX_CANVAS_PIXELS } = loadPure('../../../library/pdf-lib/src/canvasSize.ts');
const { describePdfError } = loadPure('../../../library/pdf-lib/src/loadErrors.ts');
const library = path.resolve(__dirname, '../../library/pdf-lib');

test('the bitmap follows display scaling and the app zoom, one bitmap pixel per device pixel', () => {
  // A4 at fit width in a 1000 px pane.
  for (const ratio of [1, 1.25, 1.5, 2, 0.85]) {
    const pixels = canvasPixels(950, 1343.52, ratio);
    assert.equal(pixels.width, Math.floor(950 * ratio));
    assert.equal(pixels.height, Math.floor(1343.52 * ratio));
    assert.equal(pixels.ratio, ratio);
    // Laid out at this CSS size the bitmap covers whole device pixels: nothing is resampled.
    assert.ok(Math.abs(pixels.cssWidth * ratio - pixels.width) < 1e-9 && Math.abs(pixels.cssHeight * ratio - pixels.height) < 1e-9);
    assert.ok(pixels.cssWidth <= 950 && 950 - pixels.cssWidth < 1 / ratio + 1e-9, 'the canvas is at most one device pixel short of its box');
  }
  assert.equal(canvasPixels(595, 842, 1.25).width, 743);
});

test('a bitmap never exceeds the cap; beyond it the page is stretched over its box', () => {
  // A0 at 400% (9536 x 13480 CSS px) and the largest page PDF allows at 100%.
  for (const [width, height, ratio] of [[9536, 13480, 1], [9536, 13480, 2], [14400, 14400, 1.5], [2381, 3368, 2]]) {
    const pixels = canvasPixels(width, height, ratio);
    assert.ok(pixels.width * pixels.height <= MAX_CANVAS_PIXELS, `${width}x${height}@${ratio}: ${pixels.width * pixels.height}`);
    if (width * height * ratio * ratio > MAX_CANVAS_PIXELS) {
      assert.ok(pixels.ratio < ratio && pixels.width * pixels.height > MAX_CANVAS_PIXELS * 0.99, 'as many pixels as the cap allows');
      assert.equal(pixels.cssWidth, width); assert.equal(pixels.cssHeight, height);
      assert.ok(Math.abs(pixels.width / pixels.height - width / height) < 0.001, 'aspect ratio kept');
    } else assert.equal(pixels.ratio, ratio);
  }
  assert.equal(canvasPixels(2381, 3368, 2).ratio, 2, 'A4 at 400% on a 2x display still fits');
  const bad = canvasPixels(100, 50, NaN);
  assert.deepEqual([bad.width, bad.height, bad.ratio], [100, 50, 1]);
  assert.deepEqual([canvasPixels(0.2, 0.2, 1).width, canvasPixels(0.2, 0.2, 1).height], [1, 1]);
});

test('device pixels per CSS pixel = display scaling x CSS zoom around the viewer', () => {
  assert.equal(devicePixelsPerCssPixel(1, 990, 990), 1);
  assert.equal(devicePixelsPerCssPixel(1, 1237.5, 990), 1.25, 'app UI zoom 125%');
  assert.equal(devicePixelsPerCssPixel(1.5, 841.5, 990), 1.275, '150% display, app zoom 85%');
  assert.equal(devicePixelsPerCssPixel(2, 990, 990, 1.1), 2.2, 'the browser-reported zoom wins');
  assert.equal(devicePixelsPerCssPixel(1, 1238.2, 990), 1.25, 'rounded layout widths do not produce odd ratios');
  assert.equal(devicePixelsPerCssPixel(2, 0, 0), null, 'a hidden pane has no answer');
  assert.equal(devicePixelsPerCssPixel(NaN, 100, 100), 1);
});

test('load failures become sentences; the renderer\'s text stays available', () => {
  const password = describePdfError({ name: 'PasswordException', message: 'No password given', code: 1 });
  assert.match(password.message, /암호로 보호된 PDF/);
  assert.equal(password.needsPassword, true);
  assert.equal(password.detail, 'PasswordException: No password given');
  assert.equal(describePdfError({ name: 'PasswordException', message: 'Incorrect Password' }).needsPassword, true);
  const invalid = describePdfError({ name: 'InvalidPDFException', message: 'Invalid PDF structure.' });
  assert.match(invalid.message, /손상/); assert.equal(invalid.needsPassword, false);
  assert.match(describePdfError({ name: 'MissingPDFException', message: 'Missing PDF "x.pdf".' }).message, /불러오지 못했습니다/);
  assert.match(describePdfError({ name: 'UnexpectedResponseException', message: 'Unexpected server response (403)' }).message, /불러오지 못했습니다/);
  const other = describePdfError(new Error('boom'));
  assert.match(other.message, /PDF를 열 수 없습니다/); assert.match(other.detail, /boom/);
  assert.equal(describePdfError('plain text').detail, 'plain text');
  for (const error of [password, invalid, other]) assert.ok(!/Exception|password given/i.test(error.message), 'no renderer wording in the message');
});

test('the viewer hands pdf.js its CMaps and sizes the canvas in device pixels', () => {
  const viewer = fs.readFileSync(path.join(library, 'src/components/PdfViewer.tsx'), 'utf8');
  assert.match(viewer, /getDocument\(\{[^}]*CMapReaderFactory: BundledCMapReaderFactory[^}]*StandardFontDataFactory: BundledStandardFontDataFactory/s);
  assert.match(viewer, /canvas\.width = pixels\.width/);
  assert.ok(!/canvas\.width = viewport\.width/.test(viewer), 'the bitmap is not sized in CSS pixels');
  assert.match(viewer, /releaseCanvas\(slot\)/, 'bitmaps far from the viewport are released');
  const resources = fs.readFileSync(path.join(library, 'src/pdfResources.ts'), 'utf8');
  assert.match(resources, /import\.meta\.glob\("\.\.\/node_modules\/pdfjs-dist\/cmaps\/\*\.bcmap", \{[^}]*query: "\?url&no-inline"[^}]*exhaustive: true/);
  assert.ok(!/https?:\/\//.test(resources.replace(/\/\/.*$/gm, '')), 'no network location');
});

test('the bundled CMap set includes the Korean, Japanese and Chinese encodings pdf.js asks for', { skip: !fs.existsSync(path.join(library, 'node_modules/pdfjs-dist/cmaps')) && 'pdf-lib dependencies are not installed' }, () => {
  const names = new Set(fs.readdirSync(path.join(library, 'node_modules/pdfjs-dist/cmaps')).filter(name => name.endsWith('.bcmap')).map(name => name.slice(0, -6)));
  for (const name of ['UniKS-UCS2-H', 'UniKS-UTF16-H', 'KSCms-UHC-H', 'KSC-EUC-H', 'Adobe-Korea1-UCS2', 'UniJIS-UCS2-H', 'UniGB-UCS2-H', 'UniCNS-UCS2-H', 'Identity-H']) {
    if (name === 'Identity-H') { assert.ok(!names.has(name), 'Identity is built into pdf.js'); continue; }
    assert.ok(names.has(name), name);
  }
  assert.ok(names.size >= 160, String(names.size));
  for (const font of ['FoxitSymbol.pfb', 'FoxitDingbats.pfb']) assert.ok(fs.existsSync(path.join(library, 'node_modules/pdfjs-dist/standard_fonts', font)), font);
});
