const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const vm = require('node:vm');
const output = ts.transpileModule(fs.readFileSync(require('node:path').join(__dirname, '../src/state/tabLabel.ts'), 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
const exportsObject = {};
vm.runInNewContext(output, {exports:exportsObject});
const {tabLabel} = exportsObject;
const tab = (panes, overrides = {}) => ({name:'탭 1',layout:{panes},...overrides});
test('automatic tab labels follow the representative folder and preserve explicit names', () => {
  assert.equal(tabLabel(tab([{type:'folder',path:'D:\\Pictures\\Travel\\'}])), 'Travel');
  assert.equal(tabLabel(tab([{type:'folder',path:'C:\\'}])), 'C:');
  assert.equal(tabLabel(tab([{type:'view',path:'D:\\Movies\\clip.mp4'}])), 'clip.mp4');
  assert.equal(tabLabel(tab([{type:'folder',path:'D:\\Work'}], {name:'내 작업',renamed:true})), '내 작업');
  assert.equal(tabLabel(tab([{type:'folder',path:'D:\\Work'}], {name:'탭 1',renamed:true})), '탭 1');
  assert.equal(tabLabel(tab([{type:'folder',path:'D:\\Work'}], {name:'기존 사용자 이름'})), '기존 사용자 이름');
  assert.equal(tabLabel(tab([])), '탭 1');
});
