const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Viewers read files through convertFileSrc() URLs. One large asset:// response kept the app's window
// thread busy for seconds (400 MB: 2-4 s, other commands 5-7 s, measured in a VM); 1000 KiB ranges
// kept it under 0.1 s. See library/file-domain/fileBytes.ts.
const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadFileBytes(fetch) {
  const exports = {};
  const code = ts.transpileModule(read('library/file-domain/fileBytes.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { exports, fetch, AbortController, Number, Math, Error, Promise, Array, Uint8Array: global.Uint8Array });
  return exports;
}

/** A fake asset server for a file of `size` bytes (byte i = i % 251). */
function server(size, { ranges = true, failAt = -1 } = {}) {
  const calls = []; let inFlight = 0, maxInFlight = 0;
  const bytes = Uint8Array.from({ length: size }, (_, i) => i % 251);
  const fetch = async (url, init = {}) => {
    const range = init.headers?.Range;
    calls.push(range ?? null);
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(resolve => setImmediate(resolve));
    inFlight--;
    if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const headers = new Map();
    if (!ranges || !range) {
      headers.set('content-length', String(size));
      return { status: 200, ok: true, headers: { get: k => headers.get(k) ?? null, has: k => headers.has(k) }, arrayBuffer: async () => bytes.slice().buffer };
    }
    const [a, b] = range.slice(6).split('-').map(Number);
    if (failAt >= 0 && a >= failAt) return { status: 500, ok: false, headers: { get: () => null, has: () => false }, arrayBuffer: async () => new ArrayBuffer(0) };
    const end = Math.min(b, size - 1, a + 1000 * 1024 - 1);
    headers.set('content-range', `bytes ${a}-${end}/${size}`);
    return { status: 206, ok: true, headers: { get: k => headers.get(k) ?? null, has: k => headers.has(k) }, arrayBuffer: async () => bytes.slice(a, end + 1).buffer };
  };
  return { fetch, calls, bytes, max: () => maxInFlight };
}

test('a large file is read as aligned 1000 KiB ranges, at most 4 at once, and reassembled exactly', async () => {
  const size = 1000 * 1024 * 9 + 12345;
  const s = server(size);
  const { fetchFileBytes, FILE_RANGE_BYTES } = loadFileBytes(s.fetch);
  let announced = null;
  const out = new Uint8Array(await fetchFileBytes('http://asset.localhost/x', { onLength: total => { announced = total; } }));
  assert.equal(announced, size);
  assert.equal(out.length, size);
  assert.ok(out.every((value, i) => value === i % 251), 'bytes in order');
  assert.equal(s.calls.length, 10);
  assert.ok(s.calls.every(range => range && /^bytes=\d+-\d+$/.test(range)), 'every request carries a Range');
  for (const range of s.calls) {
    const [a, b] = range.slice(6).split('-').map(Number);
    assert.equal(a % FILE_RANGE_BYTES, 0, 'aligned start');
    assert.ok(b - a + 1 <= FILE_RANGE_BYTES, 'no larger than one range');
  }
  assert.ok(s.max() <= 4, `at most 4 requests in flight (saw ${s.max()})`);
});

test('a server without Range support is read whole, as before; a small file takes one request', async () => {
  const whole = server(5000, { ranges: false });
  let announced = null;
  const out = new Uint8Array(await loadFileBytes(whole.fetch).fetchFileBytes('u', { onLength: total => { announced = total; } }));
  assert.equal(out.length, 5000); assert.equal(announced, 5000);
  const small = server(3000);
  assert.equal(new Uint8Array(await loadFileBytes(small.fetch).fetchFileBytes('u')).length, 3000);
  assert.equal(small.calls.length, 1);
});

test('refusing the size in onLength stops before the rest is read; a failed range rejects the read', async () => {
  const big = server(1000 * 1024 * 6);
  await assert.rejects(loadFileBytes(big.fetch).fetchFileBytes('u', { onLength: () => { throw new Error('too large'); } }), /too large/);
  assert.equal(big.calls.length, 1);
  const broken = server(1000 * 1024 * 6, { failAt: 1000 * 1024 * 3 });
  await assert.rejects(loadFileBytes(broken.fetch).fetchFileBytes('u'), /HTTP 500/);
});

test('no viewer reads a whole convertFileSrc() URL in one response any more', () => {
  const viewers = {
    'library/docx-lib/src/components/DocxViewer.tsx': /fetchFileBytes\(url/,
    'library/hwp-lib/src/components/HwpViewer.tsx': /fetchFileBytes\(url/,
    'library/pptx-lib/src/components/PptxViewer.tsx': /fetchFileBytes\(url/,
    'library/xlsx-lib/src/components/XlsxViewer.tsx': /fetchFileBytes\(convertFileSrc/,
    'library/sqlite-lib/src/components/SqliteViewer.tsx': /fetchFileBytes\(url\)/,
    'library/archive-lib/src/components/ArchiveFileViewer.tsx': /fetchFileBytes\(convertFileSrc/,
    'library/font-lib/src/components/FontFileViewer.tsx': /new FontFace\(fontFamily, bytes\)/,
    'library/model-lib/src/components/ModelViewer.tsx': /fetchFileBytes\(url\)/,
    'library/pdf-lib/src/components/PdfViewer.tsx': /new pdfjsLib\.PDFDataRangeTransport\(total, head\)/,
  };
  for (const [file, uses] of Object.entries(viewers)) {
    const source = read(file);
    assert.ok(uses.test(source), `${file} reads through the range helper`);
    // A plain fetch of the URL (optionally with only a signal), a loader's load(url), pdf.js given the URL, a font URL.
    const whole = /fetch\(convertFileSrc\(|fetch\(url(, \{ signal: [\w.]+ \})?\)|\.load\(\s*url|url: convertFileSrc|url\("\$\{url\}"\)/;
    assert.ok(!whole.test(source), `${file} has no whole-file read left: ${source.match(whole)?.[0]}`);
  }
  // pdf.js rejects a range that does not start on its chunk size; ours is the range size.
  assert.match(read('library/pdf-lib/src/components/PdfViewer.tsx'), /rangeChunkSize: FILE_RANGE_BYTES/);
});
