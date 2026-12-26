import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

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
const cache=fileURLToPath(new URL('../../.cache/',import.meta.url));
mkdirSync(cache,{recursive:true});
const folder=mkdtempSync(join(cache,'drag-native-'));
mkdirSync(join(folder,'Destination'));writeFileSync(join(folder,'move-me.txt'),'drag regression');
try {
  await wait(first);
  await evaluate(`((v)=>{for(const t of ['beforeunload','pagehide'])addEventListener(t,()=>localStorage.setItem('tiles-explorer:app:v1',v));localStorage.setItem('tiles-explorer:app:v1',v)})(${JSON.stringify(JSON.stringify({version:1,tabs:[{id:'t0',name:'Drag',renamed:true,splitChosen:true,layout:{version:3,split:'1x2',panes:[{id:'p0',type:'folder',path:folder,rowStart:0,colStart:0,rowSpan:1,colSpan:1},{id:'p1',type:'empty',path:'',rowStart:0,colStart:1,rowSpan:1,colSpan:1}],nextPaneId:2}}],activeTabId:'t0',recent:[],nextTabId:1}))}); localStorage.setItem('fe.viewPrefs',JSON.stringify({viewMode:'details'}));true`);
  await command('Page.reload');await new Promise(r=>setTimeout(r,500));
  await wait(`document.querySelector('[data-drop-directory]')`);
  const row=name=>`[...document.querySelectorAll('.fe-list-row, .fe-list-virtual-row, .fe-tile-card, .fe-icon-cell')].find(el=>el.textContent.includes(${JSON.stringify(name)}))`;
  await wait(row('move-me.txt'));
  const point=async expression=>evaluate(`(()=>{const r=(${expression}).getBoundingClientRect();return {x:r.left+Math.min(45,r.width/2),y:r.top+r.height/2}})()`);
  const from=await point(row('move-me.txt')),to=await point(row('Destination'));
  // The packaged app starts a native WebView2 shell drag, which CDP drag interception can't see.
  // That path is covered by explorer-stability.native.mjs (Windows helper drives the real drag).
  if(await evaluate('window.__tilesNativeFileDrag===true')){console.log('SKIP HTML drag interception: native shell drag active (see explorer-stability)');process.exit(0);}
  await command('Input.setInterceptDrags',{enabled:true});
  let dragData;
  const onDrag=({data})=>{const m=JSON.parse(data);if(m.method==='Input.dragIntercepted')dragData=m.params.data;};
  socket.addEventListener('message',onDrag);
  await command('Input.dispatchMouseEvent',{type:'mouseMoved',...from});
  await command('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',buttons:1,clickCount:1});
  for(let i=1;i<=8;i++)await command('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+20*i,y:from.y+2*i,button:'left',buttons:1});
  for(let i=0;i<50&&!dragData;i++)await new Promise(r=>setTimeout(r,100));
  if(!dragData)throw Error('Trusted mouse drag did not start');
  if(!dragData.items.some(item=>item.mimeType==='application/x-tiles-paths'))throw Error('Drag did not contain file paths');
  await command('Input.dispatchDragEvent',{type:'dragEnter',...to,data:dragData});
  await command('Input.dispatchDragEvent',{type:'dragOver',...to,data:dragData});
  await wait(`document.querySelector('.fe-folder-drop-target')`);
  await command('Input.dispatchDragEvent',{type:'drop',...to,data:dragData});
  await command('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left',buttons:0,clickCount:1});
  for(let i=0;i<100&&!existsSync(join(folder,'Destination','move-me.txt'));i++)await new Promise(r=>setTimeout(r,100));
  if(!existsSync(join(folder,'Destination','move-me.txt'))||existsSync(join(folder,'move-me.txt')))throw Error('File was not moved to the folder');
  console.log('PASS trusted mouse starts file drag, highlights folder target and moves file on disk');
  socket.removeEventListener('message',onDrag);
} finally {await command('Input.setInterceptDrags',{enabled:false}).catch(()=>{});socket.close();}
