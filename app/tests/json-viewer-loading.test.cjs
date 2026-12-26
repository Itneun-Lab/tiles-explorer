const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, find } = require('./helpers/hookFixture.cjs');

// json-lib's JsonViewer with the file read, the virtual list and the parsers stubbed.
// The virtual list renders every row, so the rendered FlatRowView props are the row list.
function viewer({ bytes, readFile, fetchError } = {}) {
  const calls = { fetch: [], invoke: [] };
  const list = { count: 0 };
  const view = fixture('../../../library/json-lib/src/components/JsonViewer.tsx', {
    '@tanstack/react-virtual': {
      observeElementRect: () => {},
      measureElement: () => 0,
      useVirtualizer: options => {
        list.count = options.count;
        return {
          getTotalSize: () => options.count * 22,
          getVirtualItems: () => Array.from({ length: Math.min(options.count, 400) }, (_, index) => ({ index, key: index, start: index * 22 })),
          measureElement: () => {},
        };
      },
    },
    '@tauri-apps/api/core': {
      convertFileSrc: path => `asset://localhost/${encodeURIComponent(path)}`,
      invoke: async (command, args) => { calls.invoke.push([command, args]); if (readFile instanceof Error) throw readFile; return readFile; },
    },
    '../../../file-domain/fileBytes': {
      fetchFileBytes: async (url, options) => {
        calls.fetch.push([url, !!options?.signal]);
        if (fetchError) throw fetchError;
        return bytes;
      },
    },
    '../parsers': {
      formatFromExtension: () => 'json',
      parseData: (_format, raw) => JSON.parse(raw),
    },
  }, { TextDecoder, AbortController });
  return { view, calls, list };
}

const utf8 = text => new TextEncoder().encode(text).buffer;
const rowsOf = tree => {
  const rows = [];
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.props?.row) rows.push(node.props);
    [].concat(node.props?.children ?? []).forEach(walk);
  };
  walk(tree);
  return rows;
};
const describe = props => props.row.kind === 'leaf'
  ? `${props.row.depth}:${props.row.label}=${JSON.stringify(props.row.node.value ?? null)}@${props.row.node.path}`
  : props.row.kind.endsWith('-open')
    ? `${props.row.depth}:${props.row.label}${props.row.isCollapsed ? '+' : '-'}@${props.row.node.path}`
    : `${props.row.depth}:${props.row.kind}`;
const text = node => {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node !== 'object') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  return text(node.props?.children);
};

test('the JSON viewer reads the file in ranges and lists every value of a small document', async () => {
  const { view, calls } = viewer({ bytes: utf8('{"a":{"b":[1,"x"]},"c":null}'), readFile: 'unused' });
  view.render({ initialFile: 'D:\\data\\small.json' });
  const tree = await view.settle();
  assert.deepEqual(calls.fetch, [['asset://localhost/D%3A%5Cdata%5Csmall.json', true]]);
  assert.deepEqual(calls.invoke, [], 'read_file is only the fallback');
  assert.deepEqual(rowsOf(tree).map(describe), [
    '0:root-@', '1:a-@a', '2:b-@a.b', '3:0=1@a.b[0]', '3:1="x"@a.b[1]', '2:array-close', '1:object-close', '1:c=null@c', '0:object-close',
  ]);
  assert.equal(find(tree, node => node.props?.className === 'jv-note'), null, 'small documents need no note');
});

test('the JSON viewer falls back to read_file when the range read fails or the bytes are not UTF-8', async () => {
  const failed = viewer({ fetchError: new Error('asset protocol off'), readFile: '[true]' });
  failed.view.render({ initialFile: 'C:\\a.json' });
  assert.deepEqual(rowsOf(await failed.view.settle()).map(describe), ['0:root-@', '1:0=true@[0]', '0:array-close']);
  // The args object comes from the viewer's realm, so compare as JSON.
  assert.equal(JSON.stringify(failed.calls.invoke), JSON.stringify([['read_file', { path: 'C:\\a.json' }]]));

  const latin = viewer({ bytes: new Uint8Array([0x22, 0xe9, 0x22]).buffer, readFile: new Error('stream did not contain valid UTF-8') });
  latin.view.render({ initialFile: 'C:\\latin1.json' });
  const tree = await latin.view.settle();
  assert.equal(JSON.stringify(latin.calls.invoke), JSON.stringify([['read_file', { path: 'C:\\latin1.json' }]]));
  assert.match(text(tree), /stream did not contain valid UTF-8/, 'read_file keeps reporting its own error');
});

test('a large JSON document opens with only the first level expanded', async () => {
  const items = Array.from({ length: 12000 }, (_, i) => ({ id: i, name: `항목 ${i}`, tags: ['a', 'b'], owner: { id: i % 7 } }));
  const raw = JSON.stringify(items, null, 2);
  assert.ok(raw.length > 1024 * 1024, 'the sample is over the large-document size');
  const { view, list } = viewer({ bytes: utf8(raw) });
  view.render({ initialFile: 'D:\\big.json' });
  let tree = await view.settle();
  assert.equal(list.count, 12002, 'root, one folded row per item and the closing bracket');
  let rows = rowsOf(tree);
  assert.deepEqual(rows.slice(0, 3).map(describe), ['0:root-@', '1:0+@[0]', '1:1+@[1]']);
  assert.equal(rows[1].row.childCount, 4);
  assert.match(text(find(tree, node => node.props?.className === 'jv-note')), /첫 단계만/);

  rows[1].onToggle(rows[1].row.node.path, rows[1].row.isCollapsed);
  tree = view.render();
  rows = rowsOf(tree);
  assert.deepEqual(rows.slice(0, 8).map(describe), ['0:root-@', '1:0-@[0]', '2:id=0@[0].id', '2:name="항목 0"@[0].name', '2:tags+@[0].tags', '2:owner+@[0].owner', '1:object-close', '1:1+@[1]']);
  rows[1].onToggle(rows[1].row.node.path, rows[1].row.isCollapsed);
  assert.equal(describe(rowsOf(view.render())[1]), '1:0+@[0]', 'folding it again');

  const buttons = label => find(view.render(), node => node.type === 'button' && text(node) === label);
  buttons('모두 펼치기').props.onClick();
  tree = view.render();
  assert.equal(list.count, 1 + 12000 * 11 + 1, 'every value listed after expand all (11 rows per item)');
  assert.equal(find(tree, node => node.props?.className === 'jv-note'), null, 'the note goes once the user chose');
  buttons('모두 접기').props.onClick();
  view.render();
  assert.equal(list.count, 1, 'collapse all folds the root too');
});

test('search opens the folded branches that hold a hit', async () => {
  const { view } = viewer({ bytes: utf8(JSON.stringify({ list: [{ name: 'alpha' }, { name: 'beta' }] })) });
  view.render({ initialFile: 'D:\\s.json' });
  let rows = rowsOf(await view.settle());
  const list = rows.find(props => props.row.label === 'list');
  list.onToggle(list.row.node.path, list.row.isCollapsed);
  assert.deepEqual(rowsOf(view.render()).map(describe), ['0:root-@', '1:list+@list', '0:object-close']);

  const search = find(view.render(), node => node.props?.title === '검색 (Ctrl+F)');
  search.props.onClick();
  const input = find(view.render(), node => node.props?.className === 'jv-search-input');
  input.props.onChange({ target: { value: 'BET' } });
  rows = rowsOf(view.render());
  assert.deepEqual(rows.map(describe), ['0:root-@', '1:list-@list', '2:0-@list[0]', '3:name="alpha"@list[0].name', '2:object-close', '2:1-@list[1]', '3:name="beta"@list[1].name', '2:object-close', '1:array-close', '0:object-close']);
});
