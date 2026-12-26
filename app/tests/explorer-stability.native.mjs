import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, renameSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import {execFileSync} from 'node:child_process';

if (process.env.NATIVE_QA_ISOLATED !== '1') throw Error('Use a disposable WebView2 profile for this functional test');
const port = Number(process.env.NATIVE_CDP_PORT ?? 9258);
let target;
for (let i = 0; i < 100 && !target; i++) {
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'page' && x.title === 'tiles-explorer'); } catch {}
  if (!target) await new Promise(resolve => setTimeout(resolve, 100));
}
if (!target) throw Error('No isolated native WebView target');
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
let id = 0; const pending = new Map();
socket.addEventListener('message', ({ data }) => { const message = JSON.parse(data), request = pending.get(message.id); if (!request) return; pending.delete(message.id); message.error ? request.reject(Error(message.error.message)) : request.resolve(message.result); });
const command = (method, params = {}) => new Promise((resolve, reject) => { const next = ++id; pending.set(next, { resolve, reject }); socket.send(JSON.stringify({ id: next, method, params })); });
const evaluate = async expression => { const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.result?.description ?? result.exceptionDetails.text); return result.result.value; };
const wait = async expression => { for (let i = 0; i < 100; i++) { if (await evaluate(`Boolean(${expression})`)) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw Error(`Timeout: ${expression}`); };
const first = `document.querySelector('.fe-root')`;
const treeNode = path => `[...${first}.querySelectorAll('.fe-tree-node')].find(node => node.dataset.treePath?.toLowerCase() === ${JSON.stringify(path.toLowerCase())})`;
const input = async (selector, value) => evaluate(`(() => { const el = ${selector}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const key = async (selector, key, extras = {}) => evaluate(`(${selector}).dispatchEvent(new KeyboardEvent('keydown', {key:${JSON.stringify(key)},bubbles:true,cancelable:true,...${JSON.stringify(extras)}})); true`);
const cache=fileURLToPath(new URL('../../.cache/',import.meta.url));mkdirSync(cache,{recursive:true});
const root=mkdtempSync(join(cache,'explorer-stability-'));
const other=join(root,'Other');mkdirSync(other);writeFileSync(join(other,'other.txt'),'other');
const roots=`[...document.querySelectorAll('.fe-root')].filter(el=>el.getBoundingClientRect().width)`;
const pane=index=>`(${roots})[${index}]`;
const item=(name,index=0)=>`[...${pane(index)}.querySelectorAll('.fe-list-row,.fe-list-virtual-row,.fe-tile-card,.fe-icon-cell')].find(el=>el.textContent.includes(${JSON.stringify(name)}))`;
const point=async expression=>evaluate(`(()=>{const element=(${expression});element.scrollIntoView({block:'nearest',inline:'nearest'});const r=element.getBoundingClientRect();if(!r.width||!r.height)throw Error('Invisible target');return {x:r.left+Math.min(40,r.width/2),y:r.top+r.height/2}})()`);
async function click(expression,modifiers=0){const p=await point(expression);if(!await evaluate(`(${expression}).contains(document.elementFromPoint(${p.x},${p.y}))`))throw Error('DOM click target is clipped or covered');await command('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:1,modifiers});await command('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount:1,modifiers});}
async function press(key,code,modifiers=0){await command('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:code,modifiers});await command('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:code,modifiers});}
async function reload(){await command('Page.enable');const loaded=new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.removeEventListener('message',listener);reject(Error('reload timeout'));},10000);const listener=({data})=>{if(JSON.parse(data).method==='Page.loadEventFired'){clearTimeout(timer);socket.removeEventListener('message',listener);resolve();}};socket.addEventListener('message',listener);});await command('Page.reload');await loaded;}
let nativePlacement;
const windowsHelper=fileURLToPath(new URL('./helpers/windowsDrag.ps1',import.meta.url));
const windows=(...args)=>execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',windowsHelper,'-AppPid',process.env.NATIVE_QA_APP_PID,'-Folder',other,...args.map(String)],{encoding:'utf8',timeout:20000,stdio:['ignore','pipe','pipe']}).trim();
async function drag(source,target,expected,modifiers=0,folderTarget=true){
 const from=await point(source),to=await point(target);let data;
 if(await evaluate('window.__tilesNativeFileDrag===true')){
  if(process.env.NATIVE_QA_INTERACTIVE!=='1')throw Error('Native Shell drags require --interactive and an unlocked, idle desktop');
  if(!nativePlacement)nativePlacement=JSON.parse(windows('-Action','Arrange','-AppWidth',1400));
  // Arrange changes the viewport, so obtain geometry again after moving windows.
  const first=await point(source),last=await point(target),ratio=await evaluate('devicePixelRatio');
  windows('-Action','Drag','-Handle',nativePlacement.explorerHandle,'-SourceHandle',nativePlacement.appHandle,'-TargetHandle',nativePlacement.appHandle,'-FromX',Math.round(nativePlacement.clientX+first.x*ratio),'-FromY',Math.round(nativePlacement.clientY+first.y*ratio),'-ToX',Math.round(nativePlacement.clientX+last.x*ratio),'-ToY',Math.round(nativePlacement.clientY+last.y*ratio),'-Modifier',modifiers===2?'Ctrl':'None');
  return;
 }
 const listener=({data:raw})=>{const message=JSON.parse(raw);if(message.method==='Input.dragIntercepted')data=message.params.data;};
 socket.addEventListener('message',listener);await command('Input.setInterceptDrags',{enabled:true});
 try{
  await command('Input.dispatchMouseEvent',{type:'mouseMoved',...from});await command('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',buttons:1,clickCount:1,modifiers});
  for(let i=1;i<=8;i++)await command('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+12*i,y:from.y+2*i,button:'left',buttons:1,modifiers});
  for(let i=0;i<50&&!data;i++)await new Promise(r=>setTimeout(r,100));
  if(!data)throw Error('Trusted drag failed to start');
  const payload=JSON.parse(data.items.find(item=>item.mimeType==='application/x-tiles-paths')?.data??'[]');
  if(payload.length!==expected)throw Error(`Expected ${expected} dragged files, got ${payload.length}`);
  await command('Input.dispatchDragEvent',{type:'dragEnter',...to,data,modifiers});await command('Input.dispatchDragEvent',{type:'dragOver',...to,data,modifiers});
  await wait(`document.querySelector('${folderTarget ? '.fe-folder-drop-target' : '.fe-drop-over,.fe-tree-drop-over'}')`);
  await command('Input.dispatchDragEvent',{type:'drop',...to,data,modifiers});await command('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left',buttons:0,clickCount:1,modifiers});
 }finally{socket.removeEventListener('message',listener);await command('Input.setInterceptDrags',{enabled:false});}
}
try{
 await wait(first);
 for(const mode of ['details','list','tiles','icons']){
  const folder=join(root,mode);mkdirSync(folder);mkdirSync(join(folder,'Destination'));
  for(const name of ['a.txt','b.txt','c.txt','tree-only.txt'])writeFileSync(join(folder,name),name);
  const thumbnailFixture=new URL('./fixtures/explorer-thumbnail.jpg',import.meta.url);
  copyFileSync(thumbnailFixture,join(folder,'thumb.jpg'));
  const panes=[{id:'p0',type:'folder',path:folder,rowStart:0,colStart:0,rowSpan:1,colSpan:1},{id:'p1',type:'folder',path:other,rowStart:0,colStart:1,rowSpan:1,colSpan:1}];
  await evaluate(`((v)=>{for(const t of ['beforeunload','pagehide'])addEventListener(t,()=>localStorage.setItem('tiles-explorer:app:v1',v));localStorage.setItem('tiles-explorer:app:v1',v)})(${JSON.stringify(JSON.stringify({version:1,tabs:[{id:'t0',name:'Stability',renamed:true,splitChosen:true,layout:{version:3,split:'1x2',panes,nextPaneId:2}}],activeTabId:'t0',recent:[],nextTabId:1}))});localStorage.setItem('fe.viewPrefs',${JSON.stringify(JSON.stringify({viewMode:mode}))});localStorage.setItem('fe.sortPrefs',JSON.stringify({sortField:'name',sortDir:'asc'}));true`);
  await reload();await wait(`${roots}.length===2`);await wait(item('a.txt'));await wait(item('other.txt',1));
  // Real mouse / keyboard selection and rename cancellation, then multi-file drag.
  await click(item('a.txt'));await press('F2',113);await wait(`${pane(0)}.querySelector('.fe-rename-input')`);await press('Escape',27);
  await wait(`!${pane(0)}.querySelector('.fe-rename-input')`);
  if(!await evaluate(`${pane(0)}.querySelector('.fe-file-list').contains(document.activeElement)`))throw Error(`${mode}: rename cancel lost list focus`);
  await click(item('a.txt'));await click(item('c.txt'),8);
  if(await evaluate(`${pane(0)}.querySelectorAll('.fe-file-list .fe-row-sel,.fe-file-list .fe-selected').length`)!==3)throw Error(`${mode}: Shift range selection failed`);
  const adjacentKey=mode==='tiles'||mode==='icons'?'ArrowRight':'ArrowDown';
  const adjacentCode=adjacentKey==='ArrowRight'?39:40;
  await click(item('a.txt'));await press(adjacentKey,adjacentCode);await press(adjacentKey,adjacentCode,8);
  if(await evaluate(`${pane(0)}.querySelectorAll('.fe-file-list .fe-row-sel,.fe-file-list .fe-selected').length`)!==2)throw Error(`${mode}: keyboard range selection failed`);
  await click(item('a.txt'));await click(item('b.txt'),2);
  const selected=await evaluate(`${pane(0)}.querySelectorAll('.fe-file-list .fe-row-sel,.fe-file-list .fe-selected').length`);
  if(selected!==2)throw Error(`${mode}: Ctrl selection count ${selected}`);
  await drag(item('a.txt'),item('Destination'),2);
  for(let i=0;i<100&&!existsSync(join(folder,'Destination','b.txt'));i++)await new Promise(r=>setTimeout(r,100));
  for(const name of ['a.txt','b.txt'])if(existsSync(join(folder,name))||readFileSync(join(folder,'Destination',name),'utf8')!==name)throw Error(`${mode}: move failed for ${name}`);
  // Ctrl+drag must copy, preserve the original, and clear drop feedback.
  await wait(item('c.txt'));await click(item('c.txt'));await drag(item('c.txt'),item('Destination'),1,2);
  for(let i=0;i<100&&!existsSync(join(folder,'Destination','c.txt'));i++)await new Promise(r=>setTimeout(r,100));
  if(!existsSync(join(folder,'c.txt'))||!existsSync(join(folder,'Destination','c.txt')))throw Error(`${mode}: Ctrl drag did not copy`);
  await wait(`!document.querySelector('.fe-folder-drop-target')`);
  // Real tree -> list click must transfer focus rather than leave two active regions.
  const tree=`${pane(0)}.querySelector('.fe-tree-node')`;
  // Clicking an existing path's tree node avoids changing the current directory.
  const currentTree=`[...${pane(0)}.querySelectorAll('.fe-tree-node')].find(el=>el.dataset.treePath?.toLowerCase()===${JSON.stringify(folder.toLowerCase())})`;
  await wait(currentTree);await click(currentTree);await click(item('c.txt'));
  if(await evaluate(`${pane(0)}.querySelector('.fe-tree-panel').matches(':focus-within')`))throw Error(`${mode}: tree retained focus`);
  if(mode==='details'){
   const before=await evaluate(`${pane(1)}.querySelector('.fe-sort-active').parentElement.className`);
   await click(`${pane(0)}.querySelector('.fe-list-header .fe-col-size')`);
   if(await evaluate(`${pane(1)}.querySelector('.fe-sort-active').parentElement.className`)!==before)throw Error('Sort leaked between panes');
   if(!await evaluate(`Boolean(${pane(0)}.querySelector('.fe-col-size .fe-sort-active'))`))throw Error('Source sort did not change');
  }
  // Navigation and selection must survive the preceding sort/rename/drag sequence.
  await click(item('Destination'));await press('Enter',13);
  await wait(`${pane(0)}.querySelectorAll('.fe-breadcrumb-btn').length>1 && [...${pane(0)}.querySelectorAll('.fe-breadcrumb-btn')].at(-1).textContent==='Destination'`);
  await press('ArrowUp',38,1);
  await wait(`Boolean((${item('Destination')})?.matches('.fe-row-sel,.fe-selected'))`);
  if(!await evaluate(`${pane(0)}.querySelector('.fe-file-list').contains(document.activeElement)`))throw Error(`${mode}: Alt+Up lost list focus`);
  await press('ArrowLeft',37,1);await wait(`[...${pane(0)}.querySelectorAll('.fe-breadcrumb-btn')].at(-1)?.textContent==='Destination'`);
  await press('ArrowRight',39,1);await wait(`[...${pane(0)}.querySelectorAll('.fe-breadcrumb-btn')].at(-1)?.textContent===${JSON.stringify(mode)}`);
  await wait(item('c.txt'));await click(item('c.txt'));
  await drag(item('c.txt'),`${pane(1)}.querySelector('.fe-list-scroll')`,1,2,false);
  for(let i=0;i<100&&!existsSync(join(other,'c.txt'));i++)await new Promise(r=>setTimeout(r,100));
  if(!existsSync(join(folder,'c.txt'))||readFileSync(join(other,'c.txt'),'utf8')!=='c.txt')throw Error(`${mode}: cross-pane copy failed`);
  // Each round uses a separate destination to avoid a replacement prompt next round.
  const nextOther=join(other,`${mode}-done`);mkdirSync(nextOther);renameSync(join(other,'c.txt'),join(nextOther,'c.txt'));
  const treeDestination=`[...${pane(0)}.querySelectorAll('.fe-tree-node')].find(el=>el.dataset.treePath?.toLowerCase()===${JSON.stringify(join(folder,'Destination').toLowerCase())})`;
  await wait(treeDestination);await click(item('tree-only.txt'));
  await drag(item('tree-only.txt'),treeDestination,1,0,false);
  for(let i=0;i<100&&!existsSync(join(folder,'Destination','tree-only.txt'));i++)await new Promise(r=>setTimeout(r,100));
  if(existsSync(join(folder,'tree-only.txt'))||!existsSync(join(folder,'Destination','tree-only.txt')))throw Error(`${mode}: native tree move failed`);
  console.log(`PASS ${mode}: native file-to-tree move`);
  await wait(item('thumb.jpg'));await click(item('thumb.jpg'));
  if(mode==='tiles'||mode==='icons')await wait(`(${item('thumb.jpg')}).querySelector('img')?.naturalWidth>0`);
  await drag(item('thumb.jpg'),item('Destination'),1,2);
  for(let i=0;i<100&&!existsSync(join(folder,'Destination','thumb.jpg'));i++)await new Promise(r=>setTimeout(r,100));
  if(!existsSync(join(folder,'thumb.jpg'))||!readFileSync(join(folder,'Destination','thumb.jpg')).equals(readFileSync(thumbnailFixture)))throw Error(`${mode}: thumbnail file drag failed`);
  console.log(`PASS ${mode}: image thumbnail drags the original file`);
  console.log(`PASS ${mode}: Enter/Alt+Up/back/forward retain selection and focus; cross-pane trusted Ctrl-copy`);
  console.log(`PASS ${mode}: rename cancel/focus, Ctrl selection, trusted multi-file move, Ctrl-copy, tree/list focus${mode==='details'?', independent pane sorting':''}`);
 }
}finally{if(nativePlacement)windows('-Action','Close','-Handle',nativePlacement.explorerHandle);socket.close();}
