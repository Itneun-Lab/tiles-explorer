const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
function load(file) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports });
  return exports;
}
const { DocumentNavigation } = load('../../library/document-view/controller.ts');
const { ViewerSession } = load('../src/panes/viewerSession.ts');

test('requested page drives rapid input; only actual observations drive the indicator', () => {
  const pages = [];
  const navigation = new DocumentNavigation(p => pages.push(p));
  navigation.reset(4);
  const first = navigation.begin(1);
  navigation.observe(0); // intermediate layout event
  const second = navigation.begin(navigation.current + 1);
  navigation.complete(first, 1); // superseded completion
  assert.equal(navigation.current, 2);
  assert.deepEqual(pages, [0]);
  navigation.complete(second, 2);
  navigation.observe(3); // scrollbar
  assert.deepEqual(pages, [0, 2, 3]);
});

test('document replacement invalidates pending operations, failures, and session callbacks', () => {
  const pages = [];
  const navigation = new DocumentNavigation(p => pages.push(p));
  const oldSession = navigation.reset(4);
  const old = navigation.begin(3);
  navigation.reset(2);
  navigation.complete(old, 3);
  assert.equal(navigation.fail(old), false);
  assert.equal(navigation.isSession(oldSession), false);
  assert.equal(navigation.current, 0);
  assert.deepEqual(pages, [0, 0]);
});

test('empty and invalid navigation are rejected; pages are clamped and failure resumes observation', () => {
  const navigation = new DocumentNavigation(() => {});
  assert.equal(navigation.begin(1), null);
  navigation.reset(4);
  assert.equal(navigation.begin(NaN), null);
  const request = navigation.begin(99.5);
  assert.equal(request.page, 3);
  navigation.fail(request);
  navigation.observe(2);
  assert.equal(navigation.current, 2);
});

test('renderer operations serialize and skip superseded queued work', async () => {
  const navigation = new DocumentNavigation(() => {});
  navigation.reset(4);
  const events = [];
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const a = navigation.begin(1);
  const running = navigation.run(a, async () => { events.push('a'); await blocked; });
  await Promise.resolve();
  const b = navigation.begin(2);
  const skipped = navigation.run(b, async () => { events.push('b'); });
  const c = navigation.begin(3);
  const latest = navigation.run(c, async () => { events.push('c'); navigation.complete(c, 3); });
  assert.deepEqual(events, ['a']);
  release();
  await Promise.all([running, skipped, latest]);
  assert.deepEqual(events, ['a', 'c']);
  assert.equal(navigation.current, 3);
});

test('new document does not wait on a previous renderer that has not completed', async () => {
  const navigation = new DocumentNavigation(() => {});
  navigation.reset(4);
  let release;
  const old = navigation.begin(3);
  const running = navigation.run(old, () => new Promise(resolve => { release = resolve; }));
  await Promise.resolve();
  navigation.reset(2);
  const next = navigation.begin(1);
  await navigation.run(next, async () => navigation.complete(next, 1));
  assert.equal(navigation.current, 1);
  release();
  await running;
  assert.equal(navigation.current, 1);
});

test('internal file acknowledgements preserve the seed; reopening an old internal path starts a session', () => {
  const session = new ViewerSession('pane', 'a');
  const generation = session.generation;
  assert.equal(session.report(generation, 'b'), true);
  session.reconcile('pane', 'b');
  assert.equal(session.seed, 'a');
  session.reconcile('pane', 'c');
  assert.equal(session.report(generation, 'late result'), false);
  session.reconcile('pane', 'b');
  assert.equal(session.seed, 'b');
});

const { PageWheel } = load('../../library/document-view/wheel.ts');
test('page wheel responds immediately, normalizes units, and limits repeated flips', () => {
  const wheel = new PageWheel();
  assert.equal(wheel.consume(24, 0, 0), 1);
  assert.equal(wheel.consume(120, 0, 69), 0);
  assert.equal(wheel.consume(2, 1, 70), 1);
  assert.equal(wheel.consume(-1, 2, 140), -1);
  wheel.reset();
  assert.equal(wheel.consume(24, 0, 361), 1);
});
test('page wheel discards stale or opposite-direction partial gestures', () => {
  const wheel = new PageWheel();
  assert.equal(wheel.consume(20, 0, 0), 0);
  assert.equal(wheel.consume(10, 0, 200), 0);
  assert.equal(wheel.consume(-20, 0, 210), 0);
  assert.equal(wheel.consume(-4, 0, 220), -1);
  assert.equal(wheel.consume(NaN, 0, 500), 0);
});
