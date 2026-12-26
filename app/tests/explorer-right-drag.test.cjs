const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Right-button drag hands the items to a folder's Windows drop menu; which folders can take them.
const mod = {};
vm.runInNewContext(ts.transpileModule(
  fs.readFileSync(path.resolve(__dirname, '../../library/file-explorer-lib/src/lib/rightDrag.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, { exports: mod });
const { rightDropAllowed } = mod;

test('a folder in another pane, a drive or a network share takes the items', () => {
  const sources = ['D:\\work\\a.txt', 'D:\\work\\photos'];
  assert.equal(rightDropAllowed(sources, 'E:\\backup'), true);
  assert.equal(rightDropAllowed(sources, 'E:\\'), true);
  assert.equal(rightDropAllowed(sources, '\\\\server\\share\\in'), true);
  // The folder the items are in: Windows offers copy here (a duplicate) and shortcuts.
  assert.equal(rightDropAllowed(sources, 'D:\\work'), true);
  // A sibling whose name starts like a dragged folder is not inside it.
  assert.equal(rightDropAllowed(sources, 'D:\\work\\photos-old'), true);
});

test('a dragged folder, or a folder inside one, does not take the items', () => {
  const sources = ['D:\\work\\a.txt', 'D:\\work\\photos'];
  assert.equal(rightDropAllowed(sources, 'D:\\work\\photos'), false);
  assert.equal(rightDropAllowed(sources, 'd:/WORK/Photos/'), false);
  assert.equal(rightDropAllowed(sources, 'D:\\work\\photos\\2026'), false);
});

test('내 PC and relative paths are not folders to drop on', () => {
  assert.equal(rightDropAllowed(['D:\\a.txt'], ''), false);
  assert.equal(rightDropAllowed(['D:\\a.txt'], 'relative\\folder'), false);
});
