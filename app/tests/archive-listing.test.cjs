const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Archive viewer listing (archive-lib/src/lib/archiveListing.ts): an archive is never
// loaded whole unless Rust reported its size and it is within the limit.
const source = path.resolve(__dirname, '../../library/archive-lib/src/lib/archiveListing.ts');
const exports_ = {};
new Function('exports', ts.transpileModule(fs.readFileSync(source, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(exports_);
const { loadListing, fromNative, WHOLE_FILE_LIMIT_BYTES, ArchiveTooLargeError } = exports_;
const MB = 1024 * 1024;

function deps(native) {
  const calls = { invoke: [], readWhole: [] };
  return {
    calls,
    invoke: async (command, args) => { calls.invoke.push([command, args]); if (native instanceof Error) throw native; return native; },
    readWhole: async file => { calls.readWhole.push(file); return { entries: [{ name: 'a.txt', size: 1, isDir: false, lastModified: 0 }], encrypted: false }; },
  };
}

test('a ZIP listed by Rust is never loaded whole, whatever its size', async () => {
  const d = deps({ kind: 'listed', format: 'zip', entries: [
    { name: 'z.txt', size: 3, isDir: false, encrypted: false, modified: [2024, 3, 15, 13, 45, 30] },
    { name: '폴더/', size: 0, isDir: true, encrypted: false, modified: null },
    { name: 'a.bin', size: 900 * MB, isDir: false, encrypted: true, modified: null },
  ] });
  const listing = await loadListing('D:\\big.zip', d);
  assert.deepEqual(d.calls.invoke, [['list_archive', { path: 'D:\\big.zip' }]]);
  assert.equal(d.calls.readWhole.length, 0);
  assert.deepEqual(listing.entries.map(e => e.name), ['폴더/', 'a.bin', 'z.txt'], 'folders first, then by name');
  assert.equal(listing.encrypted, true);
  // The stored local time is shown as that local time.
  assert.equal(listing.entries[2].lastModified, new Date(2024, 2, 15, 13, 45, 30).getTime());
  assert.equal(listing.entries[0].lastModified, 0);
});

test('other formats load whole only up to the limit', async () => {
  const small = deps({ kind: 'unlisted', size: 50 * MB });
  assert.equal((await loadListing('D:\\a.7z', small)).entries[0].name, 'a.txt');
  assert.deepEqual(small.calls.readWhole, ['D:\\a.7z']);
  const edge = deps({ kind: 'unlisted', size: WHOLE_FILE_LIMIT_BYTES });
  await loadListing('D:\\edge.rar', edge);
  assert.equal(edge.calls.readWhole.length, 1);

  const big = deps({ kind: 'unlisted', size: 800 * MB });
  await assert.rejects(loadListing('D:\\big.7z', big), error => error instanceof ArchiveTooLargeError && /800 MB/.test(error.message) && /200 MB/.test(error.message));
  assert.equal(big.calls.readWhole.length, 0);
});

test('an unknown size or a failed native listing never falls back to loading the file', async () => {
  for (const native of [{ kind: 'unlisted' }, { kind: 'unlisted', size: NaN }, { kind: 'unlisted', size: '12' }, new Error('command list_archive not found')]) {
    const d = deps(native);
    await assert.rejects(loadListing('D:\\x.zip', d));
    assert.equal(d.calls.readWhole.length, 0, JSON.stringify(native));
  }
});

test('the viewer goes through loadListing and fetches only inside the whole-file path', () => {
  const viewer = fs.readFileSync(path.resolve(__dirname, '../../library/archive-lib/src/components/ArchiveFileViewer.tsx'), 'utf8');
  // The whole file is read (in ranges, library/file-domain/fileBytes.ts) only on this path.
  assert.equal((viewer.match(/fetch\(|fetchFileBytes\(/g) ?? []).length, 1);
  const whole = viewer.slice(viewer.indexOf('async function readWhole('), viewer.indexOf('export default function ArchiveFileViewer('));
  assert.match(whole, /fetchFileBytes\(convertFileSrc\(initialFile\)\)/);
  assert.match(viewer, /loadListing\(initialFile,/);
  assert.equal(fromNative([]).encrypted, false);
});
