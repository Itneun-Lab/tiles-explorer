const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPure } = require('./helpers/hookFixture.cjs');

const { scopeSvgIds } = loadPure('../../../library/hwp-lib/src/svgIds.ts');
const layout = loadPure('../../../library/hwp-lib/src/pageLayout.ts');
const { describeHwpError } = loadPure('../../../library/hwp-lib/src/errors.ts');

// What the renderer emits for a page with a table: ids restart on every page.
const page = cell => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="794" height="1123" viewBox="0 0 794 1123">
<defs><clipPath id="body-clip-3"><rect x="68" y="132" width="658" height="877"/></clipPath>
<clipPath id="cell-clip-10"><rect x="${cell}" y="176" width="140" height="36"/></clipPath>
<linearGradient id="grad-1"><stop offset="0" stop-color="#ffffff"/></linearGradient><marker id="arrow"><path d="M0 0L4 2"/></marker><filter id="wm"><feColorMatrix/></filter></defs>
<g clip-path="url(#body-clip-3)"><g clip-path="url(#cell-clip-10)"><text x="71" y="202" font-family="함초롬바탕,'Batang',serif" fill="#000000">셀</text></g>
<rect fill="url(#grad-1)" stroke='url("#grad-1")' style="filter:url( #wm );marker-end:url(#arrow)"/><line marker-end="url(#arrow)"/>
<use href="#arrow"/><use xlink:href="#arrow"/><a href="https://example.org/#top"><text>링크</text></a>
<image href="data:image/svg+xml;utf8,<svg><rect clip-path='url(#inner)'/></svg>" width="10" height="10"/>
<text>id="cell-clip-10" url(#body-clip-3) href="#arrow" a &gt; b</text></g></svg>`;

test('ids, url() references and fragment links of one page move into that page\'s namespace', () => {
  const out = scopeSvgIds(page(70), 'hwp1-p0-');
  for (const id of ['body-clip-3', 'cell-clip-10', 'grad-1', 'arrow', 'wm']) assert.ok(out.includes(`id="hwp1-p0-${id}"`), id);
  assert.ok(out.includes('clip-path="url(#hwp1-p0-body-clip-3)"') && out.includes('clip-path="url(#hwp1-p0-cell-clip-10)"'));
  assert.ok(out.includes('fill="url(#hwp1-p0-grad-1)"') && out.includes(`stroke='url("#hwp1-p0-grad-1")'`), 'paint servers, either quote style');
  assert.ok(out.includes('style="filter:url(#hwp1-p0-wm );marker-end:url(#hwp1-p0-arrow)"') && out.includes('marker-end="url(#hwp1-p0-arrow)"'));
  assert.ok(out.includes('<use href="#hwp1-p0-arrow"/>') && out.includes('<use xlink:href="#hwp1-p0-arrow"/>'));
  // No reference is left pointing at an id that no longer exists.
  const ids = new Set([...out.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]));
  const references = [...out.replace(/<text>[^<]*<\/text>/g, '').replace(/href="data:[^"]*"/g, '').matchAll(/url\(\s*['"]?#([^)'"\s]+)/g)].map(match => match[1]);
  assert.ok(references.length >= 7 && references.every(reference => ids.has(reference)), references.join());
});

test('text content, colours, external links and data: images are not rewritten', () => {
  const out = scopeSvgIds(page(70), 'hwp1-p0-');
  assert.ok(out.includes('<text>id="cell-clip-10" url(#body-clip-3) href="#arrow" a &gt; b</text>'), 'document text that looks like markup');
  assert.ok(out.includes('fill="#000000"') && out.includes('stop-color="#ffffff"'));
  assert.ok(out.includes('<a href="https://example.org/#top">'));
  assert.ok(out.includes(`href="data:image/svg+xml;utf8,<svg><rect clip-path='url(#inner)'/></svg>"`), 'an embedded picture keeps its own references');
  assert.ok(out.includes(`font-family="함초롬바탕,'Batang',serif"`) && out.includes('viewBox="0 0 794 1123"') && out.includes('width="794"'));
  assert.equal(scopeSvgIds('<svg><text>no ids</text></svg>', 'x-'), '<svg><text>no ids</text></svg>');
});

test('two pages (and two viewers) in one document never share an id', () => {
  const first = scopeSvgIds(page(70), 'hwp1-p0-'), second = scopeSvgIds(page(253), 'hwp1-p1-'), other = scopeSvgIds(page(70), 'hwp2-p0-');
  const ids = svg => [...svg.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
  const all = [...ids(first), ...ids(second), ...ids(other)];
  assert.equal(all.length, 15);
  assert.equal(new Set(all).size, all.length);
  // The second page's cell is clipped by its own rectangle, not the first page's.
  const rect = (svg, id) => new RegExp(`id="${id}"><rect x="(\\d+)"`).exec(svg)[1];
  assert.equal(rect(second, /clip-path="url\(#([^)]*cell-clip-10)\)"/.exec(second)[1]), '253');
});

test('page offsets follow each page\'s own height and equal the sum of the slots before it', () => {
  const sizes = [{ width: 794, height: 1123 }, { width: 1123, height: 794 }, { width: 794, height: 1123 }];
  const tops = layout.pageTops(sizes);
  assert.deepEqual([...tops], [0, 1123, 1917, 3040]);
  for (const zoom of [0.5, 1, 1.25]) {
    let sum = 0;
    sizes.forEach((size, index) => {
      assert.ok(Math.abs(layout.pageOffset(tops, index, zoom) - sum) < 1e-6, `page ${index} at ${zoom}`);
      sum += layout.slotHeight(size, zoom);
    });
  }
  assert.equal(layout.pageOffset(tops, 1, 1), 1123 + layout.PAGE_GAP);
  assert.equal(layout.widestPage(sizes), 1123);
});

test('fit uses the size of the page being read', () => {
  const room = { width: 985, height: 753 };
  assert.equal(layout.fitZoom({ width: 794, height: 1123 }, room, 'width'), Math.floor((985 - 16) / 794 * 1000) / 1000);
  assert.equal(layout.fitZoom({ width: 1123, height: 794 }, room, 'width'), Math.floor((985 - 16) / 1123 * 1000) / 1000);
  assert.equal(layout.fitZoom({ width: 794, height: 1123 }, room, 'page'), Math.floor((753 - 16) / 1123 * 1000) / 1000);
  assert.equal(layout.fitZoom({ width: 100, height: 100 }, room, 'width'), 3, 'capped like the toolbar');
  assert.equal(layout.fitZoom({ width: 0, height: 0 }, room, 'width'), 0);
});

test('pages equal to the first keep its exact size; others keep their own; unknown ones fall back', () => {
  const exact = { width: 793.7066, height: 1122.5066 };
  const sizes = layout.resolvePageSizes([{ width: 793.7, height: 1122.5 }, { width: 1122.5, height: 793.7 }, null, { width: 793.7, height: 1122.5 }], exact);
  assert.equal(sizes[0], exact);
  assert.deepEqual({ ...sizes[1] }, { width: 1122.5, height: 793.7 });
  assert.equal(sizes[2], exact);
  assert.equal(sizes[3], exact);
});

test('parser errors become sentences; the raw text stays available', () => {
  const cases = [
    ['유효하지 않은 파일: 암호화된 문서는 지원하지 않습니다', /암호로 보호된 문서/],
    ['유효하지 않은 파일: HWPX 오류: ZIP 오류: Contents/header.xml UTF-8 변환 실패: invalid utf-8 sequence of 1 bytes from index 1', /암호로 보호되었거나 손상된/],
    ['유효하지 않은 파일: HWP 3.0 오류: 입출력 오류가 발생했습니다: corrupt deflate stream', /암호로 보호되었거나 손상된/],
    ['유효하지 않은 파일: 지원하지 않는 포맷입니다: 알 수 없는 파일 형식. 오류코드: UNSUPPORTED_FILE_FORMAT.', /지원하지 않는 파일 형식/],
    ['HTTP 404', /불러오지 못했습니다/],
    ['something else entirely', /문서를 열 수 없습니다/],
  ];
  for (const [raw, expected] of cases) {
    const result = describeHwpError(raw);
    assert.match(result.message, expected, raw);
    assert.equal(result.detail, raw);
    assert.ok(!/invalid utf-8|deflate|UNSUPPORTED/.test(result.message), 'no parser wording in the message');
  }
});

test('page markup is handed to React as one stable object per page', () => {
  // React assigns innerHTML again for every NEW `dangerouslySetInnerHTML` object, same string or not.
  // An object literal in the page list re-parsed every mounted page on each scroll event.
  const viewer = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../../library/hwp-lib/src/components/HwpViewer.tsx'), 'utf8');
  assert.match(viewer, /const PageSvg = memo\(/);
  assert.match(viewer, /useMemo\(\(\) => \(\{ __html: svg \}\), \[svg\]\)/);
  assert.ok(!/dangerouslySetInnerHTML=\{\{/.test(viewer), 'no inline { __html } object');
  assert.match(viewer, /scopeSvgIds\(/, 'page ids are scoped before caching');
});
