const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Details view: like Windows Explorer, a divider on the right edge of a column sizes that column only;
// the columns to its right move with it and the list scrolls sideways when the row outgrows the pane.
const columns = {};
vm.runInNewContext(ts.transpileModule(
  fs.readFileSync(path.resolve(__dirname, '../../library/file-explorer-lib/src/lib/columnResize.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, { exports: columns });
const { resizeColumn, fitColumn, rowWidth } = columns;
const start = { name: null, size: 90, type: 80, date: 172 };
const plain = value => ({ ...value });

test('widening a column changes that column only; 이름 is frozen at the width it was shown at', () => {
  assert.deepEqual(plain(resizeColumn(start, 'size', 60, 500)), { name: 500, size: 150, type: 80, date: 172 });
  assert.deepEqual(plain(resizeColumn(start, 'date', 100, 500)), { name: 500, size: 90, type: 80, date: 272 });
  assert.deepEqual(plain(resizeColumn(start, 'name', 200, 500)), { name: 700, size: 90, type: 80, date: 172 });
  // Already sized: the shown width no longer matters.
  const sized = { name: 300, size: 90, type: 80, date: 172 };
  assert.deepEqual(plain(resizeColumn(sized, 'type', -20, 900)), { name: 300, size: 90, type: 60, date: 172 });
});

test('the row grows with a widened column, so the list can scroll sideways', () => {
  const before = rowWidth({ name: 500, size: 90, type: 80, date: 172 });
  const after = rowWidth(resizeColumn(start, 'size', 400, 500));
  assert.equal(after - before, 400);
  // Unsized, 이름 counts at its minimum: a pane narrower than that scrolls instead of clipping.
  assert.equal(rowWidth(start), 120 + 90 + 80 + 172 + 26);
});

test('a column stops at its minimum width', () => {
  assert.equal(resizeColumn(start, 'date', -600, 500).date, 40);
  assert.equal(resizeColumn(start, 'name', -600, 500).name, 120);
  // A narrow pane shows 이름 under its minimum; freezing it does not keep it there.
  assert.equal(resizeColumn(start, 'size', 10, 80).name, 120);
});

test('fit sets the measured width, rounded up, never under the minimum', () => {
  assert.deepEqual(plain(fitColumn(start, 'type', 63.2, 500)), { name: 500, size: 90, type: 64, date: 172 });
  assert.deepEqual(plain(fitColumn(start, 'name', 812.4, 500)), { name: 813, size: 90, type: 80, date: 172 });
  assert.equal(fitColumn(start, 'size', 12, 500).size, 40);
  assert.equal(fitColumn(start, 'name', 0, 500).name, 120);
});

test('the start state is not changed, and widths stay whole pixels', () => {
  const from = { ...start };
  const next = resizeColumn(from, 'type', 12.6, 500.4);
  assert.deepEqual(from, start);
  assert.deepEqual(plain(next), { name: 500, size: 90, type: 93, date: 172 });
});
