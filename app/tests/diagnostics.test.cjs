const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

function load(invoke, MapType = Map) {
  const code = ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/diagnostics.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  class FakeObserver { constructor(fn) { FakeObserver.last = fn; } observe(options) { FakeObserver.options = options; } }
  vm.runInNewContext(code, { exports, Error, Map: MapType, Promise, Object, Math, PerformanceObserver: FakeObserver,
    require: name => { if (name === '@tauri-apps/api/core') return { invoke }; throw Error(name); } });
  return { exports, observer: FakeObserver };
}

test('reports keep to short strings: objects are named by type, never serialized', () => {
  const { exports } = load(async () => {});
  assert.equal(exports.describe({ content: 'secret file text' }), '[object Object]');
  assert.equal(exports.describe(['clipboard']), '[object Array]');
  assert.equal(exports.describe(null), 'null');
  const error = new TypeError('x is undefined');
  assert.match(exports.describe(error), /^TypeError: x is undefined/);
});

test('repeats are counted instead of resent, there is a cap, and a failing send never reports itself', async () => {
  const sent = [];
  const { exports } = load(async () => {});
  const report = exports.createReporter((level, source, message) => { sent.push(`${level}|${source}|${message}`); return Promise.resolve(); });
  for (let i = 0; i < 12; i++) report('error', 'window', 'same');
  assert.deepEqual(sent, ['error|window|same', 'error|window|same (10번째)']);
  report('error', 'window', 'x'.repeat(5000));
  assert.ok(sent.at(-1).length < 1100, 'a long message is cut');
  for (let i = 0; i < 300; i++) report('warn', 'console', `m${i}`);
  assert.ok(sent.length <= 200, 'at most 200 reports a session');

  let calls = 0;
  let reentrant;
  const failing = exports.createReporter(() => { calls++; reentrant('error', 'console', 'from inside send'); return Promise.reject(Error('no log')); });
  reentrant = failing;
  failing('error', 'window', 'first');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1, 'the send failing (or logging while it sends) does not loop');
});

test('once the cap is reached, new messages are not kept in memory either', () => {
  let largest = 0;
  class CountingMap extends Map { set(key, value) { super.set(key, value); largest = Math.max(largest, this.size); return this; } }
  const { exports } = load(async () => {}, CountingMap);
  const report = exports.createReporter(() => Promise.resolve());
  // A page that logs a new message every frame for hours.
  for (let i = 0; i < 5000; i++) report('warn', 'console', `frame ${i}`);
  assert.ok(largest <= 200, `kept ${largest} messages`);
});

test('Tauri\'s line for the file drag bridge\'s own messages is left out; other errors are kept', async () => {
  const sent = [];
  const { exports } = load(async (command, args) => { sent.push(`${args.level}|${args.source}|${args.message}`); });
  const page = { __TAURI_INTERNALS__: {}, addEventListener() {}, console: { error() {}, warn() {} }, document: { visibilityState: 'visible' } };
  exports.installDiagnostics(page);
  // What Tauri logs for each drag (the column is the message length; VM, 2026-12-04 and 12-07).
  page.console.error('JSON error: missing field `cmd` at line 1 column 225');
  page.console.error('JSON error: missing field `cmd` at line 1 column 1442');
  page.console.error('JSON error: missing field `payload` at line 1 column 80');
  page.console.error('TypeError: x is undefined');
  page.console.warn('JSON error: missing field `cmd` at line 1 column 67 (extra)');
  assert.deepEqual(sent, [
    'error|console|JSON error: missing field `payload` at line 1 column 80',
    'error|console|TypeError: x is undefined',
    'warn|console|JSON error: missing field `cmd` at line 1 column 67 (extra)',
  ]);
});

test('a freeze names its longest scripts', () => {
  const { exports } = load(async () => {});
  assert.equal(exports.freezeMessage({ duration: 1520.4, scripts: [
    { invoker: 'DIV.onclick', duration: 80 }, { invoker: 'Response.json.then', sourceFunctionName: 'parse', duration: 1400 }, { invoker: 'TimerHandler', duration: 20 },
  ] }), '화면 멈춤 1520ms (Response.json.then parse 1400ms, DIV.onclick 80ms)');
  assert.equal(exports.freezeMessage({ duration: 1000 }), '화면 멈춤 1000ms');
  assert.equal(exports.FREEZE_MS, 1000);
});

test('the browser test hosts (no Tauri) install nothing', () => {
  const { exports, observer } = load(async () => { throw Error('must not be called'); });
  const listeners = [];
  const fakeWindow = { addEventListener: type => listeners.push(type), console: { error() {}, warn() {} } };
  exports.installDiagnostics(fakeWindow);
  assert.deepEqual(listeners, []);
  assert.equal(observer.options, undefined);
  const tauriWindow = { __TAURI_INTERNALS__: {}, addEventListener: type => listeners.push(type), console: { error() {}, warn() {} }, document: { visibilityState: 'visible' } };
  exports.installDiagnostics(tauriWindow);
  assert.deepEqual(listeners, ['error', 'unhandledrejection']);
  assert.equal(observer.options.type, 'long-animation-frame');
});
