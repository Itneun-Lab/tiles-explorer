const test = require('node:test');
const assert = require('node:assert/strict');
const {loadPure} = require('./helpers/hookFixture.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const links = loadPure('../../src/state/panelLinks.ts');
const catalog = loadPure('../../src/state/settingsCatalog.ts');
const store = () => loadPure('../../../library/file-explorer-lib/src/lib/fileOperations.ts');
const base = () => ({nextPaneId:3,panes:[{id:'p0',type:'folder',path:'D:\\source',rowStart:0,colStart:0,rowSpan:1,colSpan:1},{id:'p1',type:'empty',path:'',rowStart:0,colStart:1,rowSpan:1,colSpan:1},{id:'p2',type:'view',path:'independent.pdf'}]});
test('linked preview follows only its folder, lock freezes it, unlink stops future selection', () => {
  let state=links.openLinkedPane(base(),'p1','p0','preview','a.jpg');
  assert.equal(state.panes[1].id,'p3');
  state=links.previewSelection(state,'p0','b.mp4');
  assert.equal(state.panes[1].path,'b.mp4');assert.equal(state.panes[2].path,'independent.pdf');
  state=links.previewLock(state,'p3',true);
  assert.equal(links.previewSelection(state,'p0','c.pdf'),state);
  state=links.previewLock(state,'p3',false,'c.pdf');assert.equal(state.panes[1].path,'c.pdf');
  state=links.previewLock(state,'p3',null);
  assert.equal(links.previewSelection(state,'p0','d.jpg'),state);
  assert.equal(links.openLinkedPane(state,'p0','p0','folder','bad'),state);
});
test('source removal cleans preview links and folder replacement does not retain old metadata', () => {
  const state=links.openLinkedPane(base(),'p1','p0','preview','a.jpg');
  const orphaned=state.panes.filter(p=>p.id!=='p0');
  assert.equal(links.cleanPanelLinks(orphaned)[0].previewSourceId,undefined);
  const replaced=links.openLinkedPane(state,'p3','p0','folder','D:\\other');
  assert.equal(replaced.panes[1].previewSourceId,undefined);
  assert.equal(replaced.panes[1].type,'folder');
});
test('only an empty cell or a viewer without a file can be taken over without asking', () => {
  assert.equal(links.paneIsBlank({type:'empty',path:''}),true);
  assert.equal(links.paneIsBlank({type:'view',path:''}),true);
  // A linked viewer whose folder has nothing selected shows nothing either.
  assert.equal(links.paneIsBlank({type:'view',path:'',previewSourceId:'p0',previewLocked:false}),true);
  assert.equal(links.paneIsBlank({type:'view',path:'D:\\source\\a.jpg'}),false);
  // 내 PC is a folder pane with an empty path: still a panel the user opened.
  assert.equal(links.paneIsBlank({type:'folder',path:''}),false);
  assert.equal(links.paneIsBlank({type:'folder',path:'D:\\source'}),false);
  assert.equal(links.paneIsBlank({type:'cmd',path:''}),false);
  assert.equal(links.paneIsBlank({type:'help',path:''}),false);
});
test('settings search supports Korean synonyms, multiple terms and no matches', () => {
  assert.equal(catalog.searchSettings('폰트').length,0);
  assert.equal(catalog.searchSettings('세로 탭')[0].id,'tab-placement');
  assert.equal(catalog.searchSettings('없는 설정xyz').length,0);
});
test('operation state preserves concurrent tasks, completed progress and recovery failure details', async () => {
  const s=store();let cancelled=0;
  s.beginFileOperation({id:'a',verb:'복사',destination:'D:\\out',filesTotal:3},async()=>{cancelled++;});
  s.beginFileOperation({id:'b',verb:'이동',destination:'D:\\out',filesTotal:2},async()=>{});
  s.updateFileOperation('a',{filesDone:1,filesTotal:3,currentFile:'a.txt'});
  s.finishFileOperation('b','failed','복구 실패; 백업: D:\\backup');
  s.dismissFileOperation();
  assert.equal(s.getFileOperations().length,1);assert.equal(s.getFileOperations()[0].filesDone,1);
  await s.cancelFileOperation('a');await s.cancelFileOperation('a');assert.equal(cancelled,1);
  assert.equal(s.getFileOperations()[0].status,'running');
  s.finishFileOperation('a','cancelled');assert.equal(s.getFileOperations()[0].status,'cancelled');
  s.updateFileOperation('a',{filesDone:3,filesTotal:3,currentFile:'late'});assert.equal(s.getFileOperations()[0].filesDone,1);
});
test('a failed cancellation keeps the live operation available to retry', async () => {
  const s=store();let attempts=0;
  s.beginFileOperation({id:'a',verb:'복사',destination:'D:\\out',filesTotal:1},async()=>{if(++attempts===1)throw Error('IPC unavailable');});
  await s.cancelFileOperation('a');assert.equal(s.getFileOperations()[0].status,'running');assert.equal(s.getFileOperations()[0].cancelling,false);
  await s.cancelFileOperation('a');assert.equal(attempts,2);
});
test('rapid requests queue in one explorer, run independently in another, and recover after failure', async () => {
  const s=store();const events=[];let release;
  const first=s.queueFileOperation('pane-a',async()=>{events.push('first');await new Promise(resolve=>{release=resolve;});throw Error('disk error');});
  const rejected=first.catch(()=>{});
  const second=s.queueFileOperation('pane-a',async()=>{events.push('second');return true;});
  await s.queueFileOperation('pane-b',async()=>{events.push('other');});
  assert.equal(events.includes('second'),false);
  release();await rejected;assert.equal(await second,true);
  assert.equal(events.indexOf('second')>events.indexOf('first'),true);
});
test('explorer preferences validate saved pins and deduplicate Windows path spellings', () => {
  const exports = {};
  const domain = loadPure('../../../library/file-domain/path.ts');
  const storage = new Map([['tiles-explorer:explorerPreferences',JSON.stringify({density:'invalid',hiddenSections:['drives','unknown'],pinned:[null,{path:'relative',name:'bad'},{path:'D:\\Folder',name:'Folder'},{path:'d:/folder/',name:'duplicate'}]})]]);
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../../library/file-explorer-lib/src/lib/explorerPreferences.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, {
    exports,localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},
    require:name=>name==='react'?{useSyncExternalStore(){}}:domain,
  });
  assert.equal(exports.getExplorerPreferences().density,'normal');
  assert.equal(exports.getExplorerPreferences().pinned.length,1);
  assert.equal(exports.getExplorerPreferences().hiddenSections.join(','),'drives');
  exports.pinFolder('d:/Folder');assert.equal(exports.getExplorerPreferences().pinned.length,1);
  exports.pinFolder('relative');assert.equal(exports.getExplorerPreferences().pinned.length,1);
  exports.pinFolder('D:\\Other');assert.equal(exports.getExplorerPreferences().pinned.length,2);
  exports.unpinFolder('D:/FOLDER/');assert.equal(exports.getExplorerPreferences().pinned.length,1);
  assert.ok(storage.get('tiles-explorer:explorerPreferences').includes('Other'));
});
