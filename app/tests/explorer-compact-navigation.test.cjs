const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { fixture, find } = require('./helpers/hookFixture.cjs');

// Compact navigation: the folder tree is replaced by a row of location buttons (내 PC + favorites).
function load(file, imports = {}, globals = {}) {
  const exports = {};
  const source = fs.readFileSync(path.resolve(__dirname, file), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { exports, require: name => imports[name], ...globals });
  return exports;
}
const paths = load('../../library/file-domain/path.ts');
function store(raw = {}) {
  const storage = new Map([['tiles-explorer:explorerPreferences', JSON.stringify(raw)]]);
  const preferences = load('../../library/file-explorer-lib/src/lib/explorerPreferences.ts', {
    react: { useSyncExternalStore: (_, get) => get() }, '../../../file-domain/path': paths,
  }, { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } });
  return { preferences, storage };
}
const favorites = load('../../library/file-explorer-lib/src/lib/favoriteFolders.ts', { '../../../file-domain/path': paths });
const builtIn = [{ name: '바탕 화면', path: String.raw`D:\Desktop`, kind: 'desktop' }, { name: '다운로드', path: String.raw`D:\Downloads`, kind: 'downloads' }];

function bar(preferences, { quickAccess = null, currentPath = String.raw`D:\Work`, shellMenus = [] } = {}) {
  const navigations = [];
  const h = fixture('../../../library/file-explorer-lib/src/components/QuickLocations.tsx', {
    '../../../file-domain/path': paths, '../lib/explorerPreferences': preferences, '../lib/favoriteFolders': favorites,
    '../lib/fileDrop': {}, '../icons': { SpecialFolderIcon: 'special-folder-icon' },
    '../hooks/useFileSystem': { getSpecialFolders: async () => builtIn, getQuickAccessFolders: async () => quickAccess, QUICK_ACCESS_CHANGED: 'qa',
      showShellContextMenu: async targets => { shellMenus.push(targets); return false; } },
  }, { window: { addEventListener() {}, removeEventListener() {} }, document: { addEventListener() {}, removeEventListener() {} } });
  h.render({ currentPath, onNavigate: target => navigations.push(target) });
  return { h, navigations };
}
const chips = tree => {
  const found = [];
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (String(node.props?.className ?? '').split(' ').includes('fe-quick-chip')) found.push(node);
    walk(node.props?.children);
  })(tree);
  return found;
};
const quickPaths = row => row.map(chip => chip.props['data-quick-path']);

test('the navigation preference defaults to the tree, rejects unknown values and survives a restart', () => {
  assert.equal(store().preferences.getExplorerPreferences().navigation, 'tree');
  assert.equal(store({ navigation: 'rail' }).preferences.getExplorerPreferences().navigation, 'tree');
  const { preferences, storage } = store();
  preferences.updateExplorerPreferences({ navigation: 'compact' });
  const again = store(JSON.parse(storage.get('tiles-explorer:explorerPreferences'))).preferences;
  assert.equal(again.getExplorerPreferences().navigation, 'compact');
  assert.equal(again.getExplorerPreferences().density, 'normal', 'row density is a separate setting');
});

test('hidden files are one shared setting: off by default, taken over from the old per-explorer value, saved', () => {
  assert.equal(store().preferences.getExplorerPreferences().showHidden, false);
  const legacy = (viewPrefs, raw = {}) => {
    const storage = new Map([['tiles-explorer:explorerPreferences', JSON.stringify(raw)], ['fe.viewPrefs', JSON.stringify(viewPrefs)]]);
    const preferences = load('../../library/file-explorer-lib/src/lib/explorerPreferences.ts', {
      react: { useSyncExternalStore: (_, get) => get() }, '../../../file-domain/path': paths,
    }, { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } });
    return { preferences, storage };
  };
  assert.equal(legacy({ showHiddenFiles: true }).preferences.getExplorerPreferences().showHidden, true, 'the old view preference is the starting value');
  assert.equal(legacy({ showHiddenFiles: true }, { showHidden: false }).preferences.getExplorerPreferences().showHidden, false, 'a saved choice wins over the old value');
  const { preferences, storage } = legacy({ showHiddenFiles: false });
  preferences.updateExplorerPreferences({ showHidden: true });
  assert.equal(JSON.parse(storage.get('tiles-explorer:explorerPreferences')).showHidden, true);
});

test('the location row lists 내 PC first, then the same favorites as the tree, and a click navigates there', async () => {
  const { preferences } = store({ pinned: [{ path: String.raw`F:\Extra`, name: 'Extra' }], hiddenFavorites: [String.raw`d:\hidden`] });
  const { h, navigations } = bar(preferences, { quickAccess: [
    { name: 'Proj', path: String.raw`E:\Proj`, kind: 'folder' }, { name: '바탕 화면', path: String.raw`D:\Desktop`, kind: 'folder' },
    { name: 'Hidden', path: String.raw`D:\Hidden`, kind: 'folder' },
  ] });
  const row = chips(await h.settle());
  assert.deepEqual(quickPaths(row), ['', String.raw`E:\Proj`, String.raw`D:\Desktop`, String.raw`F:\Extra`]);
  assert.equal(find(row[0], node => node.props?.className === 'fe-quick-label').props.children, '내 PC');
  // A known folder pinned in Quick Access keeps its own icon.
  assert.equal(find(row[2], node => node.type === 'special-folder-icon').props.kind, 'desktop');
  row[2].props.onClick();
  row[0].props.onClick();
  assert.deepEqual(navigations, [String.raw`D:\Desktop`, '']);
  h.unmount();
});

test('the button of the folder being shown is marked current; 내 PC is current on the drive list', async () => {
  const { preferences } = store();
  const current = row => quickPaths(row.filter(chip => chip.props['aria-current'] === 'location'));
  const atDesktop = bar(preferences, { currentPath: 'd:/desktop/' });
  let row = chips(await atDesktop.h.settle());
  assert.deepEqual(current(row), [String.raw`D:\Desktop`]);
  assert.match(row[1].props.className, /fe-selected/);
  atDesktop.h.unmount();
  const atRoot = bar(preferences, { currentPath: '' });
  assert.deepEqual(current(chips(await atRoot.h.settle())), ['']);
  atRoot.h.unmount();
  const below = bar(preferences, { currentPath: String.raw`D:\Desktop\sub` });
  assert.deepEqual(current(chips(await below.h.settle())), [], 'a subfolder is shown by the address bar, not by a button');
  below.h.unmount();
});

test('hiding the favorites section leaves 내 PC as the way in; the Windows menu opens for folders only', async () => {
  const { preferences } = store({ hiddenSections: ['favorites'] });
  const shellMenus = [];
  const { h } = bar(preferences, { shellMenus });
  let row = chips(await h.settle());
  assert.deepEqual(quickPaths(row), ['']);
  let prevented = 0;
  row[0].props.onContextMenu({ preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  assert.equal(shellMenus.length, 0);
  preferences.updateExplorerPreferences({ hiddenSections: [] });
  row = chips(h.render());
  assert.deepEqual(quickPaths(row), ['', String.raw`D:\Desktop`, String.raw`D:\Downloads`]);
  row[1].props.onContextMenu({ preventDefault() { prevented++; } });
  assert.equal(JSON.stringify(shellMenus), JSON.stringify([[String.raw`D:\Desktop`]]));
  h.unmount();
});

test('the row shows four locations at most; drives pinned as favorites are left to 내 PC and the rest go to the menu', async () => {
  const { preferences } = store();
  const quickAccess = [
    { name: '바탕 화면', path: String.raw`D:\Desktop`, kind: 'folder' }, { name: '다운로드', path: String.raw`D:\Downloads`, kind: 'folder' },
    { name: '문서', path: String.raw`D:\Docs`, kind: 'folder' }, { name: 'SEMS 분석', path: String.raw`D:\Work\SEMS`, kind: 'folder' },
    { name: 'Google Drive (G:)', path: 'G:' + String.fromCharCode(92), kind: 'folder' }, { name: 'Data', path: 'E:', kind: 'folder' },
  ];
  const { h } = bar(preferences, { quickAccess });
  const tree = await h.settle();
  assert.deepEqual(chips(tree).map(chip => find(chip, node => node.props?.className === 'fe-quick-label').props.children), ['내 PC', '바탕 화면', '다운로드', '문서']);
  // The fifth location is not lost: the "more" button is there for it. No drive root anywhere.
  const more = find(tree, node => node.props?.className?.startsWith('fe-quick-more'));
  assert.ok(more, 'more button');
  more.props.onClick();
  const menu = find(h.render(), node => node.props?.role === 'menu');
  const items = [].concat(menu.props.children).flat().map(item => item.props['data-quick-path']);
  assert.equal(JSON.stringify(items), JSON.stringify([String.raw`D:\Work\SEMS`]));
  h.unmount();
});

test('the explorer swaps the tree for the location buttons in the toolbar row and drops the tree toggle', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../library/file-explorer-lib/src/components/FileExplorer.tsx'), 'utf8');
  assert.match(source, /leading=\{compactNavigation \? <MemoQuickLocations /);
  assert.match(source, /\{!compactNavigation && !treeCollapsed && \(/);
  assert.match(source, /onToggleTree=\{compactNavigation \? undefined : /);
});
