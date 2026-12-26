const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function fixture() {
  const exports = {}, handlers = new Map(), pageHandlers = new Map(), requests = [], sent = [];
  let nextId = 0;
  const receive = message => { sent.push(message); requests.push(typeof message === 'string' ? JSON.parse(message) : message); };
  const bridge = {
    addEventListener(type, handler) { handlers.set(handler, type); },
    removeEventListener(type, handler) { handlers.delete(handler); },
    postMessage: receive,
    postMessageWithAdditionalObjects(message, files) { receive(message); requests.at(-1).files = files.length; },
  };
  const window = {
    __tilesNativeFileDrag: true, chrome: {webview: bridge},
    addEventListener(type, handler) { pageHandlers.set(handler, type); },
    removeEventListener(type, handler) { pageHandlers.delete(handler); },
  };
  const source = fs.readFileSync(path.resolve(__dirname, '../../library/file-explorer-lib/src/lib/fileDrop.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,
    {exports, window, crypto:{randomUUID:()=>String(++nextId)}, setTimeout, clearTimeout, URL});
  const reply = data => [...handlers.keys()].forEach(handler => handler({data}));
  return {exports, window, requests, sent, handlers, pageHandlers, reply};
}
const files = () => ({types:['Files'], files:[{}], getData:()=>''});

test('native drag keeps an immutable selection for internal drops until its own completion', async () => {
  const f=fixture(), paths=['C:\\one.txt','D:\\two.txt'];
  const completion=f.exports.startNativeFileDrag(paths);
  paths.pop();
  assert.equal(f.exports.isInternalDrag(files()),true);
  assert.deepEqual([...await f.exports.resolveDropPaths(files())],['C:\\one.txt','D:\\two.txt']);
  f.reply({type:'tiles-file-drag',id:'stale',effect:2});
  assert.equal(f.exports.isInternalDrag(files()),true);
  await assert.rejects(f.exports.startNativeFileDrag(['C:\\third.txt']),/진행 중/);
  f.reply({type:'tiles-file-drag',id:f.requests[0].id,effect:1});
  assert.equal(await completion,1);
  assert.equal(f.exports.isInternalDrag(files()),false);
  assert.equal(f.handlers.size,0);assert.equal(f.pageHandlers.size,0);
});

test('cancel, native failure and navigation release drag ownership for a subsequent operation', async () => {
  const f=fixture();
  let promise=f.exports.startNativeFileDrag(['C:\\one.txt']);
  f.reply({type:'tiles-file-drag',id:f.requests.at(-1).id,effect:0});
  assert.equal(await promise,0);
  promise=f.exports.startNativeFileDrag(['C:\\two.txt']);
  f.reply({type:'tiles-file-drag',id:f.requests.at(-1).id,error:'missing file'});
  await assert.rejects(promise,/missing file/);
  promise=f.exports.startNativeFileDrag(['C:\\three.txt']);
  [...f.pageHandlers.keys()].forEach(handler=>handler());
  await assert.rejects(promise,/취소/);
  assert.equal(f.exports.isInternalDrag(files()),false);assert.equal(f.handlers.size,0);
});

test('requests to the native bridge are JSON strings: the app handler did not answer an object', async () => {
  // With objects the real app's handler gave no answer and neither drag direction worked (VM,
  // 2026-12-07) — likely because Tauri's handler, registered first, fails on a non-string message.
  const f=fixture();
  // Files dropped from Windows Explorer: their paths come back from the native side.
  const drop=f.exports.resolveDropPaths({types:['Files'],files:[{name:'a.txt'}],getData:()=>''});
  f.reply({type:'tiles-external-files',id:f.requests[0].id,paths:['D:\\a.txt']});
  assert.deepEqual([...await drop],['D:\\a.txt']);
  // Files dragged out of the app.
  const drag=f.exports.startNativeFileDrag(['C:\\one.txt']);
  f.reply({type:'tiles-file-drag',id:f.requests[1].id,effect:1});
  assert.equal(await drag,1);
  assert.deepEqual(f.requests.map(request=>[request.type,request.files??request.paths]),[['tiles-external-files',1],['tiles-file-drag',['C:\\one.txt']]]);
  assert.deepEqual(f.sent.map(message=>typeof message),['string','string']);
});

test('invalid paths and an unavailable host cannot start a native file drag', async () => {
  const f=fixture();
  await assert.rejects(f.exports.startNativeFileDrag(['relative.txt']),/절대 경로/);
  assert.equal(f.requests.length,0);
  f.window.__tilesNativeFileDrag=false;
  await assert.rejects(f.exports.startNativeFileDrag(['C:\\one.txt']),/사용할 수 없습니다/);
});

test('dragover cursor and drop share one rule: same folder is a no-op unless Ctrl duplicates, into itself never, same drive moves', async () => {
  const f=fixture(), {planDrop,dragSourcePaths}=f.exports, keys={ctrlKey:false,shiftKey:false};
  const completion=f.exports.startNativeFileDrag(['D:\\work\\a.txt','D:\\work\\sub']);
  const sources=dragSourcePaths(files());
  assert.deepEqual([...sources],['D:\\work\\a.txt','D:\\work\\sub']);
  // Hovering the folder the files already live in (any case) shows no operation.
  assert.equal(planDrop(sources,'D:\\work',true,keys),'none');
  assert.equal(planDrop(sources,'d:\\WORK',true,{ctrlKey:false,shiftKey:true}),'none');
  // With Ctrl it is a copy: Windows Explorer makes a duplicate beside the original.
  assert.equal(planDrop(sources,'d:\\WORK',true,{ctrlKey:true,shiftKey:false}),'copy');
  // A dragged folder cannot be dropped into itself or a descendant, with or without Ctrl.
  assert.equal(planDrop(sources,'D:\\work\\sub',true,{ctrlKey:true,shiftKey:false}),'none');
  assert.equal(planDrop(sources,'D:\\work\\sub',true,keys),'none');
  assert.equal(planDrop(sources,'D:\\work\\sub\\deep',true,keys),'none');
  // Elsewhere on the same drive moves; another drive copies; modifiers override.
  assert.equal(planDrop(sources,'D:\\other',true,keys),'move');
  assert.equal(planDrop(sources,'E:\\other',true,keys),'copy');
  assert.equal(planDrop(sources,'D:\\other',true,{ctrlKey:true,shiftKey:false}),'copy');
  assert.equal(planDrop(sources,'E:\\other',true,{ctrlKey:false,shiftKey:true}),'move');
  f.reply({type:'tiles-file-drag',id:f.requests[0].id,effect:0});await completion;
  // External drags have unknown sources during dragover and default to copy.
  assert.equal(dragSourcePaths(files()),null);
  assert.equal(planDrop(null,'D:\\work',false,keys),'copy');
});

test('drive roots and trailing separators compare as the same folder', () => {
  const {planDrop}=fixture().exports, keys={ctrlKey:false,shiftKey:false};
  // Parent of C:\a.txt is the drive root, whichever way the root is written.
  for (const root of ['C:\\','c:','C:\\\\','C:/']) assert.equal(planDrop(['C:\\a.txt'],root,true,keys),'none',root);
  assert.equal(planDrop(['C:\\a.txt','c:\\B.txt'],'C:\\',true,{ctrlKey:true,shiftKey:false}),'copy');
  // A trailing separator on the destination folder does not defeat the check.
  assert.equal(planDrop(['D:\\work\\a.txt'],'D:\\work\\',true,keys),'none');
  assert.equal(planDrop(['D:\\work\\sub\\'],'D:\\work\\sub\\deep\\',true,keys),'none');
  // Moving out of a subfolder up to the root still moves (same drive).
  assert.equal(planDrop(['C:\\dir\\a.txt'],'C:\\',true,keys),'move');
  // A drive root dragged onto one of its own folders is "into itself".
  assert.equal(planDrop(['C:\\'],'C:\\dir',true,keys),'none');
  // Different roots are not confused by prefix matching.
  assert.equal(planDrop(['C:\\a.txt'],'D:\\',true,keys),'copy');
  assert.equal(planDrop(['D:\\work\\a.txt'],'D:\\workspace',true,keys),'move');
  // UNC share roots behave like drive roots.
  assert.equal(planDrop(['\\\\nas\\share\\a.txt'],'\\\\nas\\share\\',true,keys),'none');
});

test('an in-app HTML drag exposes its sources during dragover until it ends', () => {
  const f=fixture(), html={types:['application/x-tiles-paths','text/plain'],getData:()=>''};
  assert.equal(f.exports.dragSourcePaths(html),null);
  f.exports.setHtmlDragSources(['C:\\docs\\a.md']);
  assert.deepEqual([...f.exports.dragSourcePaths(html)],['C:\\docs\\a.md']);
  assert.equal(f.exports.dragSourcePaths({types:['Files']}),null,'an OS drag never reuses in-app sources');
  [...f.pageHandlers].filter(([,type])=>type==='dragend').forEach(([handler])=>handler());
  assert.equal(f.exports.dragSourcePaths(html),null);
});
