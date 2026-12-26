const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fixture } = require('./helpers/hookFixture.cjs');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

/** useMarkdown with a stub worker. `import.meta` cannot run in this CommonJS harness, so a copy is loaded. */
function markdownHook({ workers = [], noWorker = false } = {}) {
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'use-markdown-')), 'useMarkdown.ts');
  fs.writeFileSync(copy, read('library/markdown-lib/src/hooks/useMarkdown.ts').replace('import.meta.url', '"file:///hooks/"'));
  class Worker {
    constructor(url, options) {
      if (noWorker) throw new Error('no workers');
      this.url = String(url); this.options = options; this.listeners = { message: [], error: [] }; this.posted = []; this.terminated = false;
      workers.push(this);
    }
    addEventListener(type, fn) { this.listeners[type].push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = this.listeners[type].filter(f => f !== fn); }
    postMessage(content) { this.posted.push(content); }
    terminate() { this.terminated = true; }
    reply(result) { for (const fn of this.listeners.message) fn({ data: result }); }
  }
  const rendered = [];
  const f = fixture(copy, {
    dompurify: { default: { sanitize: html => `clean(${html})` } },
    './markdownRender': { renderMarkdownHtml: content => { rendered.push(content.length); return { html: `<p>${content.length}</p>`, toc: [] }; } },
  }, { Worker, URL });
  f.useComponent(({ content }) => f.exports.useMarkdown(content));
  return { f, workers, rendered };
}

test('small Markdown converts on the page at once; a large document converts in a worker meanwhile', async () => {
  const { f, workers, rendered } = markdownHook();
  const small = 'x'.repeat(1000);
  const plain = value => JSON.parse(JSON.stringify(value)); // results come from the harness's own realm
  assert.deepEqual(plain(f.render({ content: small })), { html: 'clean(<p>1000</p>)', toc: [], pending: false });
  assert.equal(workers.length, 0);
  const large = 'y'.repeat(200 * 1024);
  let result = f.render({ content: large });
  assert.equal(result.pending, true);
  assert.equal(workers.length, 1);
  assert.match(workers[0].url, /markdown\.worker\.ts/);
  assert.equal(workers[0].posted[0], large);
  assert.deepEqual(rendered, [1000], 'the large document was not converted on the page');
  workers[0].reply({ html: '<h1>big</h1>', toc: [{ level: 1, text: 'big', id: 'big' }] });
  result = await f.settle();
  assert.deepEqual(plain(result), { html: 'clean(<h1>big</h1>)', toc: [{ level: 1, text: 'big', id: 'big' }], pending: false });
  f.unmount();
  assert.equal(workers[0].terminated, true, 'unmount ends the worker');
});

test('a newer large document replaces a busy worker instead of queueing behind it', async () => {
  const { f, workers } = markdownHook();
  f.render({ content: 'a'.repeat(100 * 1024) });
  f.render({ content: 'b'.repeat(100 * 1024) });
  assert.equal(workers.length, 2);
  assert.equal(workers[0].terminated, true);
  workers[0].reply({ html: 'stale', toc: [] }); // listeners were removed; nothing changes
  workers[1].reply({ html: 'fresh', toc: [] });
  const result = await f.settle();
  assert.equal(result.html, 'clean(fresh)');
  f.render({ content: 'c'.repeat(100 * 1024) });
  assert.equal(workers.length, 2, 'an idle worker is reused');
});

test('without workers the hook converts on the page, as before', async () => {
  const { f, rendered } = markdownHook({ noWorker: true });
  f.render({ content: 'z'.repeat(100 * 1024) });
  const result = await f.settle();
  assert.equal(result.html, `clean(<p>${100 * 1024}</p>)`);
  assert.equal(result.pending, false);
  assert.deepEqual(rendered, [100 * 1024]);
});

test('large code files are shown without colouring; colouring 5 MB froze the window for 4 s', () => {
  const pane = read('app/src/panes/ViewPane.tsx');
  assert.match(pane, /const TEXT_HIGHLIGHT_MAX_CHARS = 512 \* 1024;/);
  assert.match(pane, /const plain = lang !== "" && textContent\.length > TEXT_HIGHLIGHT_MAX_CHARS;/);
  assert.ok(pane.includes('`\\`\\`\\`${plain ? "" : lang}\\n${textContent}'), 'the fence drops the language when too big');
});

test('terminal input is queued per tab: a program that does not read cannot hold the other tabs', () => {
  const rust = read('library/cmd-lib/src-tauri/src/lib.rs');
  const write = rust.slice(rust.indexOf('pub async fn pty_write('), rust.indexOf('pub async fn pty_resize('));
  assert.match(write, /h\.input\.push\(data\.into_bytes\(\)\)\?/);
  assert.doesNotMatch(write, /write_all|\.writer/, 'no blocking write while the tab map is locked');
  const create = rust.slice(rust.indexOf('pub async fn pty_create('), rust.indexOf('pub async fn pty_write('));
  assert.match(create, /InputQueue::start\(&id, writer\)/);
  const queue = rust.slice(rust.indexOf('impl InputQueue {'), rust.indexOf('pub struct PtyHandle {'));
  assert.match(queue, /\.name\(format!\("pty-input-\{id\}"\)\)/);
  assert.match(queue, /for chunk in queue \{/);
  // The backlog limit (cmd-lib input_queue_tests) refuses whole writes; the terminal says so.
  assert.match(queue, /waiting > 0 && waiting \+ bytes\.len\(\) > INPUT_BACKLOG_LIMIT/);
  const terminal = read('library/cmd-lib/src/components/Terminal.tsx');
  assert.match(terminal, /startsWith\("input-backlog"\)/);
  assert.equal((terminal.match(/invoke\("pty_write", \{ id, data \}\)\.catch\(reportWriteError\)/g) ?? []).length, 2);
});

test('asset:// is answered from a blocking worker thread, with Tauri\'s scope check kept', () => {
  const lib = read('app/src-tauri/src/lib.rs');
  assert.match(lib, /\.register_asynchronous_uri_scheme_protocol\("asset", asset_protocol::handle\)/);
  const handler = read('app/src-tauri/src/asset_protocol.rs');
  assert.match(handler, /tauri::async_runtime::spawn_blocking\(move \|\| \{/);
  assert.match(handler, /if !scope\.is_allowed\(&path\) \{/);
  assert.match(handler, /SafePathBuf::new/);
  assert.match(handler, /const MAX_LEN: u64 = 1000 \* 1024;/, 'same per-range cap the viewers read in');
});
