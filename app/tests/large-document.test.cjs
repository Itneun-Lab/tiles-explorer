const test = require('node:test');
const assert = require('node:assert/strict');
const { deflateRawSync, crc32 } = require('node:zlib');
const { loadWith } = require('./helpers/hookFixture.cjs');

const doc = loadWith('../../../library/document-view/largeDocument.ts', { TextDecoder, DataView, Uint8Array });

/** A ZIP of the given entries (name → text or Buffer), written the way Office writes one. */
function zip(files, { comment = '', zip64 = {} } = {}) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content), packed = deflateRawSync(data), n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    // zip64[name]: list this size in a ZIP64 extra field, as a writer does past 4 GB.
    const extra = name in zip64 ? Buffer.alloc(12) : Buffer.alloc(0);
    if (extra.length) { extra.writeUInt16LE(1, 0); extra.writeUInt16LE(8, 2); extra.writeBigUInt64LE(BigInt(zip64[name]), 4); }
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(extra.length ? 0xffffffff : data.length, 24); entry.writeUInt16LE(n.length, 28); entry.writeUInt16LE(extra.length, 30); entry.writeUInt32LE(offset, 42);
    locals.push(local, n, packed); central.push(Buffer.concat([entry, n, extra]));
    offset += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(central), c = Buffer.from(comment), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(c.length, 20);
  return new Uint8Array(Buffer.concat([...locals, dir, end, c]));
}

test('the central directory gives names and uncompressed sizes, also behind a comment', () => {
  const entries = doc.zipEntries(zip({ 'word/document.xml': 'x'.repeat(1000), '한글.png': Buffer.alloc(7) }, { comment: 'note' }));
  assert.equal(JSON.stringify(entries.map(e => [e.name, e.size])), JSON.stringify([['word/document.xml', 1000], ['한글.png', 7]]));
  const big = doc.zipEntries(zip({ 'ppt/media/v.mp4': 'x' }, { zip64: { 'ppt/media/v.mp4': 5 * 2 ** 32 + 7 } }));
  assert.equal(big[0].size, 5 * 2 ** 32 + 7, 'a ZIP64 size is read from the extra field');
  assert.equal(doc.zipEntries(new Uint8Array(100)), null);
  assert.equal(doc.zipEntries(zip({ a: 'b' }).subarray(0, 40)), null);
});

test('a docx asks first only when its body text is over 5 MB', () => {
  const limit = doc.DOCX_BODY_LIMIT_BYTES;
  assert.equal(limit, 5 * 1024 * 1024);
  assert.equal(doc.largeDocx(zip({ 'word/document.xml': 'a'.repeat(limit) })), null);
  const big = doc.largeDocx(zip({ 'word/document.xml': 'a'.repeat(limit + 1) }));
  assert.match(big.title, /본문 5\.0MB/);
  // Pictures do not count: a large file with a small body opens directly.
  assert.equal(doc.largeDocx(zip({ 'word/document.xml': '<w/>', 'word/media/p.png': Buffer.alloc(limit * 2) })), null);
  assert.equal(doc.largeDocx(new Uint8Array(64)), null);
  // The main part saved under another number still counts.
  assert.ok(doc.largeDocx(zip({ 'word/document2.xml': 'a'.repeat(limit + 1) })));
  assert.equal(doc.largeDocx(zip({ 'word/documentation.xml': 'a'.repeat(limit + 1) })), null);
});

test('a deck asks first only above 5,000 slides; layouts and rels do not count', () => {
  const deck = n => { const files = { 'ppt/presentation.xml': '<p/>', 'ppt/slideLayouts/slideLayout1.xml': '<l/>' };
    for (let i = 1; i <= n; i++) { files[`ppt/slides/slide${i}.xml`] = '<s/>'; files[`ppt/slides/_rels/slide${i}.xml.rels`] = '<r/>'; }
    return zip(files); };
  assert.equal(doc.largePptx(deck(doc.PPTX_SLIDE_LIMIT)), null);
  assert.match(doc.largePptx(deck(doc.PPTX_SLIDE_LIMIT + 1)).title, /슬라이드 5,001장/);
});
