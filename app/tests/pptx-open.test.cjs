const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, find, loadPure, loadWith } = require('./helpers/hookFixture.cjs');

const MIB = 1024 * 1024;
const utf16 = text => [...text].flatMap(ch => [ch.charCodeAt(0), 0]);
const ascii = text => [...text].map(ch => ch.charCodeAt(0));
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const file = (...parts) => Uint8Array.from(parts.flat());
const deck = file([0x50, 0x4b, 3, 4], new Array(26).fill(0), ascii('ppt/presentation.xml'), [1, 2, 3]);
const otherZip = file([0x50, 0x4b, 3, 4], new Array(26).fill(0), ascii('mimetype'), ascii('content.xml'));
const encrypted = file(OLE, new Array(600).fill(0), utf16('EncryptionInfo'), new Array(40).fill(0), utf16('EncryptedPackage'));
const legacy = file(OLE, new Array(600).fill(0), utf16('PowerPoint Document'));
const JSZIP_TEXT = "Can't find end of central directory : is this a zip file ? If it is, see https://stuk.github.io/jszip/documentation/howto/read_zip.html";

/** The viewer module with a stand-in renderer; `open` decides what the renderer does with the file. */
function load(open, bytes, fetch = async () => ({ ok: true, arrayBuffer: async () => bytes.buffer }), imports = {}) {
  const pure = name => loadPure('../../../library/document-view/' + name + '.ts');
  class Navigation { current = 0; reset() {} invalidate() {} setCount() {} observe() {} begin() { return {}; } run() { return Promise.resolve(); } }
  const body = { clientWidth: 700, clientHeight: 450, addEventListener() {}, removeEventListener() {} };
  const host = { clientWidth: 650, replaceChildren() {}, querySelectorAll() { return []; } };
  const f = fixture('../../../library/pptx-lib/src/components/PptxViewer.tsx', {
    '../../../document-view/pageField': pure('pageField'),
    '../../../document-view/keyboard': { focusDocumentViewer() {}, navigateDocumentKey() {} },
    '../../../document-view/wheel': { PageWheel: class {} },
    '../../../document-view/controller': { DocumentNavigation: Navigation },
    '../../../document-view/navigation': { scrollPageIntoView() {}, visiblePageIndex() { return -1; } },
    '../../../document-view/largeDocument': loadWith('../../../library/document-view/largeDocument.ts', { TextDecoder, DataView, Uint8Array }),
    ...imports,
    '@tauri-apps/api/core': { convertFileSrc: p => p },
    '@aiden0z/pptx-renderer': { PptxViewer: { open } },
    // The real range reader (library/file-domain/fileBytes.ts) over this test's fetch.
    '../../../file-domain/fileBytes': loadWith('../../../library/file-domain/fileBytes.ts', { fetch }),
  }, {
    fetch, AbortController,
    document: { createElement: () => ({ style: {} }) },
    getComputedStyle: () => ({ paddingLeft: '8', paddingRight: '8', paddingTop: '8', paddingBottom: '8' }),
    ResizeObserver: class { observe() {} disconnect() {} },
  });
  const attach = tree => {
    find(tree, n => n.props?.className === 'px-body').props.ref.current = body;
    find(tree, n => n.props?.className === 'px-host').props.ref.current = host;
  };
  const show = async (props = {}) => { f.render({ initialFile: 'deck.pptx', ...props }, attach); await f.settle(); return f.render({ initialFile: 'deck.pptx', ...props }, attach); };
  const again = async (props = {}) => { f.render({ initialFile: 'deck.pptx', ...props }, attach); await f.settle(); return f.render({ initialFile: 'deck.pptx', ...props }, attach); };
  return { ...f, show, again };
}
const api = load(async () => ({ slideCount: 1, destroy() {} }), deck).exports;
const text = (tree, className) => find(tree, n => n.props?.className === className)?.props.children;

test('a deck with a large picture or video is within the zip limits, a zip bomb is not', () => {
  const small = api.pptxZipLimits(200 * 1024);
  // Small files keep the renderer's totals for untrusted input: 200 KB cannot honestly unpack to 80 MB.
  assert.equal(small.maxEntryUncompressedBytes, 64 * MIB);
  assert.equal(small.maxTotalUncompressedBytes, 256 * MIB);
  assert.equal(small.maxMediaBytes, small.maxTotalUncompressedBytes);
  assert.ok(small.maxEntryUncompressedBytes > 32 * MIB, 'a 33 MB picture no longer stops the deck');
  // Media is stored almost uncompressed, so the allowance follows the file size.
  const video = api.pptxZipLimits(37 * MIB);
  assert.ok(video.maxEntryUncompressedBytes >= 37 * MIB && video.maxTotalUncompressedBytes >= 37 * MIB);
  const large = api.pptxZipLimits(300 * MIB);
  assert.equal(large.maxEntryUncompressedBytes, 600 * MIB);
  assert.equal(large.maxTotalUncompressedBytes, 1200 * MIB);
  assert.equal(large.maxMediaBytes, 1200 * MIB);
  assert.ok(large.maxEntries >= 20000 && large.maxConcurrency === 8);
  // The allowance stops growing, and a file above 1 GiB is not read at all: everything is unpacked
  // inside the app's own window.
  const ceiling = api.pptxZipLimits(1024 * MIB);
  assert.equal(ceiling.maxEntryUncompressedBytes, 1024 * MIB);
  assert.equal(ceiling.maxTotalUncompressedBytes, 2048 * MIB);
  assert.equal(api.pptxTooLarge(1024 * MIB), null);
  assert.equal(api.pptxTooLarge(NaN), null);
  assert.match(api.pptxTooLarge(1536 * MIB), /너무 커서\(1\.5 GB\)/);
  for (const bad of [NaN, -1, undefined, Infinity]) assert.equal(api.pptxZipLimits(bad).maxTotalUncompressedBytes, 256 * MIB);
});

test('the file signature tells a deck from a protected, legacy or unrelated file', () => {
  assert.equal(api.pptxContainer(new Uint8Array(0)), 'empty');
  assert.equal(api.pptxContainer(deck), 'pptx');
  assert.equal(api.pptxContainer(otherZip), 'zip');
  assert.equal(api.pptxContainer(encrypted), 'encrypted');
  assert.equal(api.pptxContainer(legacy), 'legacy');
  assert.equal(api.pptxContainer(file(OLE, new Array(600).fill(0), utf16('WordDocument'))), 'ole');
  assert.equal(api.pptxContainer(file(ascii('%PDF-1.7'))), 'other');
  // A large file: the zip directory (or the OLE directory of a legacy .ppt) is at the end.
  const big = new Uint8Array(3 * MIB); big.set([0x50, 0x4b, 3, 4]);
  assert.equal(api.pptxContainer(big), 'zip');
  big.set(ascii('ppt/presentation.xml'), big.length - 4000);
  assert.equal(api.pptxContainer(big), 'pptx');
  const oldDeck = new Uint8Array(3 * MIB); oldDeck.set(OLE); oldDeck.set(utf16('PowerPoint Document'), oldDeck.length - 512);
  assert.equal(api.pptxContainer(oldDeck), 'legacy');
});

test('failures are explained in Korean, without the zip library wording', () => {
  const jszip = Error(JSZIP_TEXT);
  const messages = {
    encrypted: api.pptxFailure(encrypted, jszip), legacy: api.pptxFailure(legacy, jszip), legacyNoError: api.pptxFailure(legacy),
    pdf: api.pptxFailure(file(ascii('%PDF-1.7')), jszip), zip: api.pptxFailure(otherZip), empty: api.pptxFailure(new Uint8Array(0), jszip),
    limit: api.pptxFailure(deck, Error('PPTX zip limit exceeded: ppt/media/a.bin is 83886080 bytes > maxEntryUncompressedBytes 67108864')),
    broken: api.pptxFailure(deck, Error("Corrupted zip: can't find end of central directory")),
  };
  assert.match(messages.encrypted, /암호/);
  assert.match(messages.legacy, /구형 PowerPoint 형식\(\.ppt\)/);
  assert.equal(messages.legacyNoError, messages.legacy);
  assert.match(messages.pdf, /PPTX\) 파일이 아니에요/);
  assert.match(messages.zip, /아니거나 손상된/);
  assert.match(messages.empty, /빈 파일/);
  assert.match(messages.limit, /커지는 파일/);
  assert.match(messages.broken, /손상/);
  for (const [name, message] of Object.entries(messages)) assert.ok(/[가-힣]/.test(message) && !/jszip|https?:|zip file|central directory|maxEntry/i.test(message), `${name}: ${message}`);
  assert.equal(api.pptxFailure(deck), api.PPTX_NO_SLIDES);
  // An unknown renderer error keeps its detail: there is nothing better to say.
  assert.equal(api.pptxFailure(deck, Error('boom')), 'PPTX 읽기 실패: boom');
  assert.equal(api.pptxFailure(deck, 'text'), 'PPTX 읽기 실패: text');
});

test('the viewer passes size-based limits and shows the message that fits the file', async () => {
  // Opened: limits follow the size of the fetched file, no message.
  let options;
  const big = new Uint8Array(40 * MIB); big.set(deck);
  let viewer = load(async (_buffer, _host, o) => { options = o; return { slideCount: 3, slideWidth: 960, slideHeight: 540, destroy() {} }; }, big);
  let tree = await viewer.show();
  assert.equal(options.zipLimits.maxEntryUncompressedBytes, 80 * MIB);
  assert.equal(options.zipLimits.maxTotalUncompressedBytes, 256 * MIB);
  assert.ok(!text(tree, 'px-error') && !text(tree, 'px-empty') && find(tree, n => n.props?.className === 'px-toolbar dv-toolbar'));
  viewer.unmount();
  // A file above the ceiling is refused from its announced size, before it is read or parsed.
  let read = false, parsed = false;
  viewer = load(async () => { parsed = true; return { slideCount: 1, destroy() {} }; }, deck,
    async () => ({ ok: true, headers: { get: name => name === 'content-length' ? String(1536 * MIB) : null }, arrayBuffer: async () => { read = true; return deck.buffer; } }));
  tree = await viewer.show();
  assert.match(text(tree, 'px-error'), /너무 커서/);
  assert.ok(!read && !parsed && !find(tree, n => n.props?.className === 'px-toolbar dv-toolbar'));
  viewer.unmount();
  // A real deck without slides: a plain notice, not an error, and no page toolbar.
  viewer = load(async () => ({ slideCount: 0, destroy() {} }), deck);
  tree = await viewer.show();
  assert.equal(text(tree, 'px-empty'), api.PPTX_NO_SLIDES);
  assert.ok(!text(tree, 'px-error') && !find(tree, n => n.props?.className === 'px-toolbar dv-toolbar'));
  viewer.unmount();
  // Files the renderer opens as "no slides" without any error (a legacy .ppt, another zip format).
  viewer = load(async () => ({ slideCount: 0, destroy() {} }), legacy);
  tree = await viewer.show();
  assert.match(text(tree, 'px-error'), /구형 PowerPoint 형식/);
  assert.ok(!text(tree, 'px-empty'));
  viewer.unmount();
  viewer = load(async () => ({ slideCount: 0, destroy() {} }), otherZip);
  assert.match(text(await viewer.show(), 'px-error'), /아니거나 손상된/);
  viewer.unmount();
  // The renderer throws jszip's text for a password-protected file.
  viewer = load(async () => { throw Error(JSZIP_TEXT); }, encrypted);
  tree = await viewer.show();
  assert.match(text(tree, 'px-error'), /암호로 보호된/);
  assert.ok(!/jszip|zip file/i.test(text(tree, 'px-error')));
  viewer.unmount();
});

test('a deck over the slide limit waits for 열기; the system app is offered when the host can open it', async () => {
  const large = { '../../../document-view/largeDocument': { largePptx: () => ({ title: '슬라이드 9,999장', detail: '멈출 수 있어요.' }) } };
  let opened = 0;
  const viewer = load(async () => { opened++; return { slideCount: 9999, slideWidth: 960, slideHeight: 540, destroy() {} }; }, deck, undefined, large);
  const external = [];
  const props = { onOpenExternal: async path => { external.push(path); } };
  let tree = await viewer.show(props);
  const gate = find(tree, n => n.props?.className === 'dv-gate');
  assert.ok(gate, 'the card is shown');
  assert.equal(opened, 0, 'nothing is drawn before 열기');
  const button = label => find(tree, n => n.type === 'button' && n.props.children === label);
  button('시스템 앱으로 열기').props.onClick();
  await viewer.settle();
  assert.deepEqual(external, ['deck.pptx']);
  button('열기').props.onClick();
  tree = await viewer.again(props);
  assert.equal(opened, 1, '열기 draws the deck');
  assert.ok(!find(tree, n => n.props?.className === 'dv-gate'));
  viewer.unmount();
  // Without a host callback there is only 열기.
  const plain = load(async () => ({ slideCount: 1, destroy() {} }), deck, undefined, large);
  tree = await plain.show();
  assert.ok(find(tree, n => n.props?.className === 'dv-gate') && !find(tree, n => n.type === 'button' && n.props.children === '시스템 앱으로 열기'));
  plain.unmount();
});
