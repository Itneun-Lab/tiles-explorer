import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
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

const cache = fileURLToPath(new URL('../../.cache/',import.meta.url));
mkdirSync(cache,{recursive:true});
const folder=mkdtempSync(join(cache,'benchmark-native-'));
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#4a7"/></svg>';
writeFileSync(join(folder,'01-photo.svg'),svg);writeFileSync(join(folder,'03-photo.svg'),svg.replace('#4a7','#a74'));
writeFileSync(join(folder,'02-video.mp4'),readFileSync(new URL('./fixtures/mixed-video.mp4',import.meta.url)));
mkdirSync(join(folder,'Subfolder'));
const outside=mkdtempSync(join(cache,'benchmark-copy-'));writeFileSync(join(outside,'copied.txt'),'benchmark transfer');
const press=async(key,code,modifiers=0)=>{await command('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:code,modifiers});await command('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:code,modifiers});};
async function reloadPage() {
  await command('Page.enable');
  let onLoad, timer;
  const loaded=new Promise((resolve,reject)=>{
    onLoad=({data})=>{if(JSON.parse(data).method==='Page.loadEventFired')resolve();};
    socket.addEventListener('message',onLoad);
    timer=setTimeout(()=>reject(Error('Page load timeout')),10000);
  });
  try {await command('Page.reload');await loaded;}finally{clearTimeout(timer);socket.removeEventListener('message',onLoad);}
}
const row=name=>`[...${first}.querySelectorAll('.fe-list-row')].find(el=>el.querySelector('.fe-file-name')?.textContent===${JSON.stringify(name)})`;
const pick = async name => {await evaluate(`${first}.querySelector('.fe-file-list').focus();(${row(name)}).click();true`);};
const searchSettings = async query => {
  await evaluate(`document.querySelector('button[title="설정"]').click();true`);
  await wait(`document.querySelector('.settings-dialog')?.open`);
  await input(`document.querySelector('input[aria-label="설정 검색"]')`,query);
  await wait(`document.querySelector('.settings-search-results button')`);
  await evaluate(`document.querySelector('.settings-search-results button').click();true`);
};
const closeSettings=()=>evaluate(`document.querySelector('.settings-close').click();true`);
try {
  await wait(`${first}`);
  const panes=[{id:'p0',type:'folder',path:folder,rowStart:0,colStart:0,rowSpan:1,colSpan:1},{id:'p1',type:'empty',path:'',rowStart:0,colStart:1,rowSpan:1,colSpan:1}];
  await evaluate(`((v)=>{for(const t of ['beforeunload','pagehide'])addEventListener(t,()=>localStorage.setItem('tiles-explorer:app:v1',v));localStorage.setItem('tiles-explorer:app:v1',v)})(${JSON.stringify(JSON.stringify({version:1,tabs:[{id:'t0',name:'탭 1',renamed:false,splitChosen:true,layout:{version:3,split:'1x2',panes,nextPaneId:2}}],activeTabId:'t0',recent:[],nextTabId:1}))});true`);
  await reloadPage();
  await wait(first);
  await wait(row('01-photo.svg'));
  await pick('01-photo.svg');
  // Since the v2 workspace the panel menu lives in the pane header, outside .fe-root.
  await evaluate(`${first}.closest('.pane-cell').querySelector('button[title="패널 메뉴"]').click();true`);
  await evaluate(`[...document.querySelectorAll('.pane-menu-item')].find(el=>el.textContent.includes('미리보기 연결')).click();true`);
  await wait(`document.querySelector('.picker-cell:not([disabled])')`);
  await evaluate(`document.querySelector('.picker-cell:not([disabled])').click();true`);
  await wait(`document.querySelector('.mixed-media .pv-single-img')?.naturalWidth`);
  await pick('02-video.mp4');
  await wait(`document.querySelector('.mixed-media video')?.readyState===4`);
  if(!await evaluate(`${first}.contains(document.activeElement)`))throw Error('Linked preview stole explorer focus');
  if(!await evaluate(`document.querySelector('.mixed-media video').paused`))throw Error('Linked video autoplayed');
  await evaluate(`[...document.querySelectorAll('.preview-linkbar button')].find(el=>el.textContent==='잠금').click();true`);
  await pick('03-photo.svg');
  if(await evaluate(`document.querySelector('.view-filename').textContent`)!=='02-video.mp4')throw Error('Preview lock changed file');
  await evaluate(`[...document.querySelectorAll('.preview-linkbar button')].find(el=>el.textContent==='잠금 해제').click();true`);
  await wait(`document.querySelector('.view-filename').textContent==='03-photo.svg'`);
  console.log('PASS linked photo/video preview, no focus steal/autoplay, lock and current-selection unlock');
  await evaluate(`${first}.querySelector('.fe-file-list').focus();true`);
  // Command search is hidden for now (COMMAND_PALETTE_ENABLED in App.tsx): Ctrl+Shift+P opens nothing.
  await press('P',80,10);
  await new Promise(resolve=>setTimeout(resolve,300));
  if(await evaluate(`Boolean(document.querySelector('.command-palette'))||Boolean(document.querySelector('button[aria-label="명령 검색"]'))`))throw Error('Command search should stay hidden');
  console.log('PASS command search stays hidden (Ctrl+Shift+P, titlebar)');
  await searchSettings('간결');
  await evaluate(`[...document.querySelectorAll('#settings-panel-appearance .scale-btn')].find(el=>el.textContent==='간결').click();true`);
  await closeSettings();
  await wait(`${first}.dataset.density==='compact' && (${row('01-photo.svg')}).getBoundingClientRect().height===24`);
  await searchSettings('hover');
  await evaluate(`(()=>{const button=document.querySelector('#setting-path-hover + button');if(button.getAttribute('aria-pressed')==='true')button.click();return true})()`);
  await closeSettings();
  await evaluate(`${first}.querySelectorAll('.fe-breadcrumb-toggle')[${await evaluate(`${first}.querySelectorAll('.fe-breadcrumb-toggle').length-1`)}].click();true`);
  await wait(`document.querySelector('.fe-seg-preview-item')`);
  if(await evaluate(`document.querySelectorAll('.fe-address-input').length`)!==0)throw Error('Chevron entered path editing');
  await press('ArrowDown',40);
  if(!await evaluate(`document.activeElement.matches('.fe-seg-preview-item')`))throw Error('Dropdown keyboard navigation failed');
  await press('Escape',27);
  await wait(`!document.querySelector('.fe-seg-preview')`);
  console.log('PASS settings search/jump, independent compact density and explicit keyboard breadcrumb dropdown');
  // The old toolbar pin/section-hide buttons are gone (favorites now mirror Windows Quick Access,
  // sections are managed in settings — covered by explorer-tree-management.test.cjs).
  await reloadPage();
  await wait(first);
  await wait(`${first}.dataset.density==='compact'`);
  await wait(`document.querySelector('.preview-linkbar')`);
  console.log('PASS density/preview-link persistence across reload');
  await pick('01-photo.svg');
  await wait(`document.querySelector('.view-filename').textContent==='01-photo.svg'`);
  await evaluate(`[...document.querySelectorAll('.preview-linkbar button')].find(el=>el.textContent==='연결 해제').click();true`);
  await pick('02-video.mp4');
  if(await evaluate(`document.querySelector('.view-filename').textContent`)!=='01-photo.svg')throw Error('Disconnected viewer followed selection');
  await pick('Subfolder');
  // Since the v2 workspace the panel menu lives in the pane header, outside .fe-root.
  await evaluate(`${first}.closest('.pane-cell').querySelector('button[title="패널 메뉴"]').click();true`);
  await wait(`[...document.querySelectorAll('.pane-menu-item')].some(el=>el.textContent.includes('다른 셀에서'))`);
  await evaluate(`[...document.querySelectorAll('.pane-menu-item')].find(el=>el.textContent.includes('다른 셀에서')).click();true`);
  await wait(`document.querySelector('.picker-cell:not([disabled])')`);
  await evaluate(`document.querySelector('.picker-cell:not([disabled])').click();true`);
  await wait(`document.querySelector('.app-confirm')?.open`);
  await evaluate(`document.querySelector('.app-confirm button').click();true`);
  await wait(`!document.querySelector('.app-confirm')`);
  if(!await evaluate(`Boolean(document.querySelector('.view-filename'))`))throw Error('Cancelled replacement removed viewer');
  await evaluate(`document.querySelector('.picker-cell:not([disabled])').click();true`);
  await wait(`document.querySelector('.app-confirm')?.open`);
  await evaluate(`document.querySelector('.app-confirm-accept').click();true`);
  await wait(`document.querySelectorAll('.fe-root').length===2`);
  // The last location button, not a fixed index: the test folder is deeper on some machines.
  await wait(`[...[...document.querySelectorAll('.fe-root')].at(-1).querySelectorAll('.fe-breadcrumb-btn')].at(-1)?.textContent==='Subfolder'`);
  console.log('PASS preview unlink and open folder in another cell with cancel/confirm replacement');
  await evaluate(`(()=>{const dt=new DataTransfer();dt.setData('application/x-tiles-paths',${JSON.stringify(JSON.stringify([join(outside,'copied.txt')]))});${first}.querySelector('.fe-file-list').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt,ctrlKey:true}));return true})()`);
  // The title-bar "작업" button shows only while a copy/move runs; a one-file copy may finish first.
  for(let i=0;i<200&&!existsSync(join(folder,'copied.txt'));i++)await new Promise(r=>setTimeout(r,50));
  if(!existsSync(join(folder,'copied.txt')))throw Error('Copy operation did not reach disk');
  await wait(`!document.querySelector('.app-operations-btn')`);
  console.log('PASS native copy reached disk and the operations button hides when idle');
  writeFileSync(join(cache,'benchmark-operations.png'),Buffer.from((await command('Page.captureScreenshot',{format:'png'})).data,'base64'));
} finally {socket.close();}
