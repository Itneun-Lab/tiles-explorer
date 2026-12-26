const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.resolve(__dirname, '../../library/document-view/navigation.ts'), 'utf8');
const exportsObject = {};
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
  exports: exportsObject,
  getComputedStyle: element => ({ paddingTop: String(element.paddingTop) }),
});
const { scrollPageIntoView, visiblePageIndex } = exportsObject;

for (const zoom of [0.85, 1, 1.25]) {
  test(`page fit navigation uses CSS offsets at UI zoom ${zoom}`, () => {
    let actual;
    const container = {
      offsetHeight: 500, clientHeight: 496, clientTop: 2, paddingTop: 12, scrollTop: 100,
      getBoundingClientRect: () => ({ top: 70, height: 500 * zoom }),
      scrollTo: result => { actual = result; },
    };
    const page = { getBoundingClientRect: () => ({ top: 70 + 414 * zoom }) };
    scrollPageIntoView(container, page);
    assert.ok(Math.abs(actual.top - 500) < 0.001);
    assert.equal(actual.behavior, 'instant');
  });

  test(`observed page follows greatest visible area at UI zoom ${zoom}`, () => {
    const container = {
      offsetHeight: 500, clientHeight: 496, clientTop: 2,
      getBoundingClientRect: () => ({ top: 70, height: 500 * zoom }),
    };
    const page = (top, bottom) => ({ getBoundingClientRect: () => ({ top: 70 + top * zoom, bottom: 70 + bottom * zoom }) });
    assert.equal(visiblePageIndex(container, [page(-300, 100), page(120, 520)]), 1);
    assert.equal(visiblePageIndex(container, [page(-100, 300), page(320, 720)]), 0);
    assert.equal(visiblePageIndex(container, []), -1);
    // A pane showing several whole pages is "on" the first of them, not the middle one.
    assert.equal(visiblePageIndex(container, [page(10, 110), page(120, 220), page(230, 330), page(340, 640)]), 0);
    assert.equal(visiblePageIndex(container, [page(-90, 10), page(20, 120), page(130, 230), page(240, 340)]), 1);
    // The page just navigated to wins while it is shown in full (last pages cannot scroll to the top).
    assert.equal(visiblePageIndex(container, [page(-90, 10), page(20, 120), page(130, 230), page(240, 340)], 3), 3);
    assert.equal(visiblePageIndex(container, [page(-90, 10), page(20, 120), page(130, 230), page(240, 640)], 3), 1);
    // A whole small page beats a larger page that is only partly shown.
    assert.equal(visiblePageIndex(container, [page(-400, 190), page(200, 300), page(310, 900)]), 1);
  });
}
