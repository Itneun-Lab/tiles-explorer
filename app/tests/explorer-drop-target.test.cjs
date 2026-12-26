const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const filename = path.resolve(__dirname, '../../library/file-explorer-lib/src/components/FileList.tsx');
const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let handler;
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'handleRootDrop') handler = node.getText(source);
  ts.forEachChild(node, visit);
}
visit(source);
const compiled = ts.transpileModule(handler + '\nexports.drop = handleRootDrop;', {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
// The drop rule itself lives in fileDrop.ts (shared with the dragover cursor); run the real one.
const fileDrop = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../../library/file-explorer-lib/src/lib/fileDrop.ts'), 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, {exports:fileDrop});
const {planDrop} = fileDrop;

for (const [label, destination, sources, ctrlKey, expectedOp] of [
  ['file into child folder', 'D:\\parent\\Child', ['D:\\parent\\a.txt'], false, 'move'],
  ['Ctrl copies into child folder', 'D:\\parent\\Child', ['D:\\parent\\a.txt'], true, 'copy'],
  ['other pane background', null, ['D:\\other\\a.txt'], false, 'move'],
  ['same folder background', null, ['D:\\parent\\a.txt'], false, null],
  ['Ctrl in the same folder makes a duplicate', null, ['D:\\parent\\a.txt', 'D:\\PARENT\\Child'], true, 'copy'],
  ['Ctrl does not copy a directory into itself', 'D:\\parent\\Child', ['D:\\parent\\Child'], true, null],
  ['directory into itself', 'D:\\parent\\Child', ['D:\\parent\\Child'], false, null],
  ['directory into descendant', 'D:\\parent\\Child\\Nested', ['D:\\parent\\Child'], false, null],
]) {
  test(`drop target: ${label}`, async () => {
    const exports = {}, calls = [];
    vm.runInNewContext(compiled, {
      exports, path:'D:\\parent', hasTilesMime:()=>true, isInternalDrag:()=>true, planDrop,
      resolveDropPaths:async()=>sources, updateDropFolder(){}, dropDepthRef:{current:1},
      setIsDropOver(){}, setError(message){throw Error(message);},
      onDropPaste:(paths,op,dest)=>calls.push({paths,op,dest}),
    });
    await exports.drop({preventDefault(){}, ctrlKey, dataTransfer:{}, target:{closest:()=>destination?{dataset:{dropDirectory:destination}}:null}});
    assert.equal(calls.length, expectedOp ? 1 : 0);
    if (expectedOp) {
      assert.equal(calls[0].dest, destination ?? 'D:\\parent');
      assert.equal(calls[0].op, expectedOp);
    }
  });
}

test('drop rule: the same folder is nothing, a duplicate with Ctrl, never a move', () => {
  const same = ['D:\\parent\\a.txt'];
  const plan = (keys, sources = same, destination = 'D:\\parent') => planDrop(sources, destination, true, { ctrlKey: false, shiftKey: false, ...keys });
  assert.equal(plan({}), 'none');
  assert.equal(plan({ ctrlKey: true }), 'copy');
  assert.equal(plan({ shiftKey: true }), 'none');
  assert.equal(plan({ ctrlKey: true }, same, 'D:\\parent\\'), 'copy');
  // A drive root is the parent of its files.
  assert.equal(plan({ ctrlKey: true }, ['C:\\a.txt'], 'C:\\'), 'copy');
  assert.equal(plan({}, ['C:\\a.txt'], 'C:\\'), 'none');
  // Sources from two folders: an ordinary copy or move into the destination.
  assert.equal(plan({}, ['D:\\parent\\a.txt', 'D:\\other\\b.txt']), 'move');
});
