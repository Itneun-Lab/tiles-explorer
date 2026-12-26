const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {fixture}=require('./helpers/hookFixture.cjs');

// Folder 크기/내용 in the explorer's Properties dialog (FolderSizeRows + useFolderSize), with the
// Tauri event bridge and the measure/cancel commands replaced by controllable stubs.
function screen({listenFails=false}={}){
 const log=[],listeners=new Map(),measures=[],listens=[];
 const event={listen(name,handler){
  const ready={};ready.promise=new Promise((resolve,reject)=>{ready.resolve=resolve;ready.reject=reject;});
  listens.push(ready);
  if(listenFails){ready.reject(Error('no event bridge'));return ready.promise;}
  listeners.set(name,handler);log.push(['listen',name]);
  ready.resolve(()=>{listeners.delete(name);log.push(['unlisten',name]);});
  return ready.promise;
 }};
 const io={
  measureFolder(folder,requestId){log.push(['measure',folder,requestId]);let resolve,reject;const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});measures.push({folder,requestId,resolve,reject});return promise;},
  cancelFolderSize(requestId){log.push(['cancel',requestId]);return Promise.resolve();},
 };
 const f=fixture('../../../library/file-explorer-lib/src/components/FolderSizeRows.tsx',{'@tauri-apps/api/event':event,'../hooks/useFileSystem':io});
 const progress=(requestId,size)=>listeners.get(`folder-size:progress:${requestId}`)?.({payload:size});
 return {f,log,measures,listeners,progress};
}
const text=node=>{if(node==null||node===false||node===true)return '';if(typeof node==='string'||typeof node==='number')return String(node);if(Array.isArray(node))return node.map(text).join('');if(node.type==='td')return text(node.props?.children)+' | ';return text(node.props?.children);};
const size=(bytes,files,folders,unreadable=0)=>({bytes,files,folders,unreadable});

test('a folder shows 계산 중…, then the totals so far, then the result; closing after that cancels nothing',async()=>{
 const s=screen();
 let tree=s.f.render({path:'C:\\work'});
 assert.match(text(tree),/크기 \| 계산 중… \| 내용 \|  \|/);
 await s.f.settle();
 const [{requestId,folder}]=s.measures;
 assert.equal(folder,'C:\\work');
 assert.ok(s.listeners.has(`folder-size:progress:${requestId}`),'listening before measuring');
 s.progress(requestId,size(1536,3,1));tree=await s.f.settle();
 assert.match(text(tree),/크기 \| 1\.5 KB계산 중… \|/,'while counting: the short size only, then 계산 중…');
 assert.match(text(tree),/파일 3개, 폴더 1개/);
 s.measures[0].resolve(size(5*1048576,1200,34));tree=await s.f.settle();
 assert.match(text(tree),/크기 \| 5\.0 MB \(5,242,880 바이트\) \| 내용 \| 파일 1,200개, 폴더 34개 \|/);
 assert.doesNotMatch(text(tree),/계산 중/);
 s.progress(requestId,size(1,1,1));tree=await s.f.settle();
 assert.match(text(tree),/파일 1,200개/,'a progress event after the result does not replace it');
 s.f.unmount();
 assert.equal(s.log.filter(([kind])=>kind==='cancel').length,0);
 assert.ok(s.log.some(([kind])=>kind==='unlisten'));
});

test('closing while it measures cancels that request and stops listening',async()=>{
 const s=screen();
 s.f.render({path:'C:\\big'});await s.f.settle();
 const {requestId}=s.measures[0];
 s.f.unmount();
 assert.deepEqual(s.log.filter(([kind])=>kind==='cancel'),[['cancel',requestId]]);
 assert.equal(s.listeners.size,0);
 s.measures[0].reject('Cancelled');await s.f.settle();
});

test('closed before measuring started (StrictMode cleanup): no measure, no cancel, the listener is removed',async()=>{
 const s=screen();
 s.f.render({path:'C:\\quick'});
 s.f.unmount();               // listen() has not resolved yet
 await s.f.settle();
 assert.equal(s.measures.length,0);
 assert.equal(s.log.filter(([kind])=>kind==='cancel').length,0);
 assert.equal(s.listeners.size,0);
});

test('a new path cancels the old request and measures the new folder under a new id',async()=>{
 const s=screen();
 s.f.render({path:'C:\\a'});await s.f.settle();
 s.f.render({path:'C:\\b'});await s.f.settle();
 assert.deepEqual(s.measures.map(item=>item.folder),['C:\\a','C:\\b']);
 assert.notEqual(s.measures[0].requestId,s.measures[1].requestId);
 assert.deepEqual(s.log.filter(([kind])=>kind==='cancel'),[['cancel',s.measures[0].requestId]]);
 s.measures[0].resolve(size(9,9,9));
 s.measures[1].resolve(size(0,0,0));
 const tree=await s.f.settle();
 assert.match(text(tree),/크기 \| 0 바이트 \| 내용 \| 파일 0개, 폴더 0개 \|/,'an empty folder shows 0, and the old answer is ignored');
 s.f.unmount();
});

test('an unreadable folder says so; items it could not read are noted; no event bridge still measures',async()=>{
 const failed=screen();
 failed.f.render({path:'C:\\denied'});await failed.f.settle();
 failed.measures[0].reject('Access is denied. (os error 5)');
 assert.match(text(await failed.f.settle()),/크기 \| 확인할 수 없음 \| 내용 \| 확인할 수 없음 \|/);
 failed.f.unmount();
 const partial=screen({listenFails:true});
 partial.f.render({path:'C:\\mixed'});await partial.f.settle();
 assert.equal(partial.measures.length,1,'measured even though progress events are unavailable');
 partial.measures[0].resolve(size(2048,2,0,3));
 assert.match(text(await partial.f.settle()),/읽지 못한 항목 3개는 빼고 셌습니다/);
 partial.f.unmount();
});

test('byte formatting and where the rows are used',()=>{
 const {f}=screen();const format=f.exports.formatFolderBytes;
 assert.equal(format(0),'0 바이트');
 assert.equal(format(1023),'1,023 바이트');
 assert.equal(format(3*1073741824),'3.00 GB (3,221,225,472 바이트)');
 assert.equal(format(3*1073741824,false),'3.00 GB');
 assert.equal(format(1536,false),'1.5 KB');
 assert.equal(format(512,false),'512 바이트');
 assert.equal(format(2*1099511627776),'2.00 TB (2,199,023,255,552 바이트)');
 const list=fs.readFileSync(path.join(__dirname,'../../library/file-explorer-lib/src/components/FileList.tsx'),'utf8');
 assert.match(list,/propertiesEntry\.isDir\s*\?\s*<FolderSizeRows path=\{propertiesEntry\.path\} \/>/,'folders (not drives, not files) get the measured rows');
});
