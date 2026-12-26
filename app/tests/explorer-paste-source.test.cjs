const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const file = path.resolve(__dirname, '../../library/file-explorer-lib/src/lib/pasteSource.ts');
const mod = {};
vm.runInNewContext(
  ts.transpileModule(fs.readFileSync(file, 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,
  {exports:mod},
);
const {choosePasteSource} = mod;

const appCopy = {paths:['D:\\old\\a.txt'], mode:'copy'};
const appCut = {paths:['D:\\old\\a.txt'], mode:'cut'};
const own = (cut = false) => ({paths:['D:\\old\\a.txt'], cut, replaced:false});

test('Remote Desktop copy after a Tiles copy pastes the remote files, not the old Tiles copy', () => {
  // RDP puts FileGroupDescriptor/FileContents on the clipboard and no CF_HDROP.
  assert.equal(choosePasteSource(appCopy, {paths:[], cut:false, replaced:true}), 'shell');
  assert.equal(choosePasteSource(appCut, {paths:[], cut:false, replaced:true}), 'shell');
});

test('Explorer copy after a Tiles cut follows Explorer', () => {
  assert.equal(choosePasteSource(appCut, {paths:['D:\\old\\a.txt'], cut:false, replaced:true}), 'files');
  assert.equal(choosePasteSource(appCopy, {paths:['E:\\b.txt'], cut:false, replaced:true}), 'files');
});

test('Tiles copy still on the clipboard uses the in-app clipboard', () => {
  assert.equal(choosePasteSource(appCopy, own(false)), 'app');
  assert.equal(choosePasteSource(appCut, own(true)), 'app');
});

test('a failed clipboard write keeps the in-app copy newest until something else writes', () => {
  // Write failed: the clipboard still holds an older Explorer copy, but nothing changed since the attempt.
  assert.equal(choosePasteSource(appCopy, {paths:['E:\\older.txt'], cut:false, replaced:false}), 'app');
  assert.equal(choosePasteSource(appCopy, {paths:[], cut:false, replaced:false}), 'app');
});

test('unreadable clipboard falls back to the in-app clipboard, then the shell', () => {
  assert.equal(choosePasteSource(appCopy, null), 'app');
  assert.equal(choosePasteSource(null, null), 'shell');
});

test('empty in-app clipboard uses the Windows clipboard', () => {
  assert.equal(choosePasteSource(null, {paths:['E:\\b.txt'], cut:true, replaced:true}), 'files');
  assert.equal(choosePasteSource(null, {paths:[], cut:false, replaced:true}), 'shell');
  assert.equal(choosePasteSource({paths:[], mode:'copy'}, {paths:['E:\\b.txt'], cut:false, replaced:false}), 'files');
});
