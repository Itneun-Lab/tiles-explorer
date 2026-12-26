const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Icons view: Ctrl+wheel steps through a fixed list of icon sizes, up to 256 pixels.
const zoom = {};
vm.runInNewContext(ts.transpileModule(
  fs.readFileSync(path.resolve(__dirname, '../../library/file-explorer-lib/src/lib/iconZoom.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, { exports: zoom });
const WIDE = 2000;

test('the sizes go from 32 to 256, the largest a 512 pixel thumbnail keeps sharp', () => {
  const steps = [...zoom.ICON_ZOOM_STEPS];
  assert.equal(steps[0], 32);
  assert.equal(steps.at(-1), 256);
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b));
  assert.equal(new Set(steps).size, steps.length);
  // The earlier range (32 to 80 in steps of 8) is still there, with larger sizes after it.
  assert.deepEqual(steps.slice(0, 7), [32, 40, 48, 56, 64, 72, 80]);
  assert.ok(steps.length - 7 >= 3);
});

test('each wheel step moves one size, and stops at both ends', () => {
  const up = [32];
  while (zoom.stepIconZoom(up.at(-1), 1, WIDE) !== up.at(-1)) up.push(zoom.stepIconZoom(up.at(-1), 1, WIDE));
  assert.deepEqual(up, [...zoom.ICON_ZOOM_STEPS]);
  assert.equal(zoom.stepIconZoom(80, 1, WIDE), 96);
  assert.equal(zoom.stepIconZoom(96, -1, WIDE), 80);
  assert.equal(zoom.stepIconZoom(256, 1, WIDE), 256);
  assert.equal(zoom.stepIconZoom(32, -1, WIDE), 32);
});

test('a cell is never wider than the list', () => {
  // 256 pixel icon: 296 pixel cell, which needs 296 + 8 + 8 + 4 pixels of list.
  assert.equal(zoom.iconCellWidth(256), 296);
  assert.equal(zoom.fittingIconSize(256, 316), 256);
  assert.equal(zoom.fittingIconSize(256, 315), 192);
  assert.equal(zoom.fittingIconSize(256, 200), 128);
  // The chosen size is the limit: a wide list does not enlarge it.
  assert.equal(zoom.fittingIconSize(64, WIDE), 64);
  // Narrower than any cell, or not measured: the smallest size.
  assert.equal(zoom.fittingIconSize(256, 60), 32);
  assert.equal(zoom.fittingIconSize(256, 0), 32);
});

test('zooming in stops where the next cell would not fit, and zooming out starts from the size shown', () => {
  assert.equal(zoom.stepIconZoom(128, 1, 200), 128);
  assert.equal(zoom.stepIconZoom(128, 1, 220), 160);
  // The pane was narrowed after zooming to 256: 128 is shown, so one step out gives 96.
  const shown = zoom.fittingIconSize(256, 200);
  assert.equal(zoom.stepIconZoom(shown, -1, 200), 96);
});

test('thumbnails come in three widths, so zooming does not make a new one at every step', () => {
  assert.deepEqual([...zoom.THUMBNAIL_WIDTHS], [128, 256, 512]);
  // Tiles (36 px) and icons 32..64 share 128; 72..128 share 256; 160..256 use 512, the width the
  // photo and video grids and the cache batch write.
  assert.deepEqual([16, 32, 36, 64].map(zoom.thumbnailWidth), [128, 128, 128, 128]);
  assert.deepEqual([72, 96, 128].map(zoom.thumbnailWidth), [256, 256, 256]);
  assert.deepEqual([160, 192, 256, 400].map(zoom.thumbnailWidth), [512, 512, 512, 512]);
  // Every width is at least twice the icon (sharp on high-DPI screens), up to the 512 limit.
  for (const size of zoom.ICON_ZOOM_STEPS) assert.ok(zoom.thumbnailWidth(size) >= Math.min(512, size * 2), String(size));
  assert.equal(new Set(zoom.ICON_ZOOM_STEPS.map(zoom.thumbnailWidth)).size, 3);
});
