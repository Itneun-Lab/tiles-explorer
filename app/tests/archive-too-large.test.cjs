const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, find, loadWith } = require('./helpers/hookFixture.cjs');

// One Error for both vm contexts, so the viewer's `instanceof Error` sees the listing's errors.
const listing = loadWith('../../../library/archive-lib/src/lib/archiveListing.ts', { Error });
const BIG = 300 * 1024 * 1024;

function viewer(native) {
  const calls = [];
  const s = fixture('../../../library/archive-lib/src/components/ArchiveFileViewer.tsx', {
    '@tauri-apps/api/core': {
      invoke: async (command, args) => { calls.push([command, args]); return native(args.path); },
      convertFileSrc: path => `asset://${path}`,
    },
    'libarchive.js': { Archive: {} },
    '../lib/archiveListing': listing,
    '../../../file-domain/fileBytes': { fetchFileBytes: async () => { throw Error('must not read the file'); } },
  }, { Error });
  return { s, calls };
}
const text = node => [].concat(node?.props?.children ?? []).map(child => typeof child === 'string' ? child : text(child)).join('');
const button = tree => find(tree, node => node.type === 'button' && /시스템 앱으로 열기/.test(text(node)));

test('a too-large archive offers the system app when the host gives a way to open it', async () => {
  const opened = [];
  const { s } = viewer(() => ({ kind: 'unlisted', size: BIG }));
  s.render({ initialFile: 'D:\\big.7z', onOpenExternal: async path => { opened.push(path); } });
  const tree = await s.settle();
  assert.match(text(find(tree, node => node.props?.className === 'af-error')), /200 MB/);
  button(tree).props.onClick();
  await s.settle();
  assert.deepEqual(opened, ['D:\\big.7z']);
});

test('a failed system open is shown; no host callback means no button', async () => {
  const { s } = viewer(() => ({ kind: 'unlisted', size: BIG }));
  s.render({ initialFile: 'D:\\big.7z', onOpenExternal: async () => { throw 'no app for .7z'; } });
  let tree = await s.settle();
  button(tree).props.onClick();
  tree = await s.settle();
  assert.ok(find(tree, node => node.props?.role === 'alert' && /no app for \.7z/.test(text(node))));

  const plain = viewer(() => ({ kind: 'unlisted', size: BIG })).s;
  plain.render({ initialFile: 'D:\\big.7z' });
  assert.equal(button(await plain.settle()), null);
});

test('other read failures do not offer the system app', async () => {
  const { s } = viewer(() => { throw Error('broken'); });
  s.render({ initialFile: 'D:\\x.7z', onOpenExternal: async () => {} });
  const tree = await s.settle();
  assert.match(text(find(tree, node => node.props?.className === 'af-error')), /broken/);
  assert.equal(button(tree), null);
});
