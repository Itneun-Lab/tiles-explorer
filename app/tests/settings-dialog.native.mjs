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

try {
  await wait(`document.querySelector('button[title="설정"]')`);
  await evaluate(`document.querySelector('button[title="설정"]').focus();document.querySelector('button[title="설정"]').click();true`);
  await wait(`document.querySelector('.settings-dialog')?.open`);
  await evaluate(`document.querySelector('#settings-tab-general').click();true`);
  const inspect=()=>evaluate(`(()=>{const dialog=document.querySelector('.settings-dialog');const rect=dialog.getBoundingClientRect();return {modal:dialog.matches(':modal'),tabs:dialog.querySelectorAll('[role=tab]').length,panels:[...dialog.querySelectorAll('[role=tabpanel]')].filter(x=>!x.hidden).length,focus:dialog.contains(document.activeElement),width:rect.width,height:rect.height,left:rect.left,right:rect.right,bottom:rect.bottom,viewport:[innerWidth,innerHeight]}})()`);
  const initial=await inspect();
  if(!initial.modal||initial.tabs!==4||initial.panels!==1||!initial.focus) throw Error('Invalid modal/tab state: '+JSON.stringify(initial));
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
  await wait(`document.querySelector('#settings-tab-appearance').getAttribute('aria-selected')==='true'`);
  const scroll=await evaluate(`(()=>{const body=document.querySelector('.settings-body');body.scrollTop=10000;return {top:body.scrollTop,overflow:getComputedStyle(body).overflowY,needsScroll:body.scrollHeight>body.clientHeight,hasFontPicker:Boolean(document.querySelector('.font-list'))}})()`);
  if((scroll.needsScroll&&scroll.top===0)||scroll.hasFontPicker||scroll.overflow!=='auto') throw Error('Invalid settings scroll or removed font picker: '+JSON.stringify(scroll));
  await evaluate(`document.querySelector('.settings-body').scrollTop=0;document.querySelector('.scale-custom-input').focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(document.querySelector('.scale-custom-input'),'200');document.querySelector('.scale-custom-input').dispatchEvent(new Event('input',{bubbles:true}));true`);
  await wait(`document.querySelector('.settings-footer').textContent.includes('200%')`);
  const zoomed=await inspect();
  if(Math.abs(zoomed.width-initial.width)>1 || zoomed.right>zoomed.viewport[0] || zoomed.bottom>zoomed.viewport[1]) throw Error('Modal escapes viewport at 200%: '+JSON.stringify(zoomed));
  await evaluate(`[...document.querySelectorAll('.settings-footer button')].find(x=>x.textContent==='적용').click();true`);
  await wait(`!document.querySelector('.settings-footer').textContent.includes('미리보기')`);
  await evaluate(`[...document.querySelectorAll('.scale-btn')].find(x=>x.title==='100%').click();true`);
  await wait(`document.querySelector('.settings-footer').textContent.includes('미리보기')`);
  await evaluate(`[...document.querySelectorAll('.settings-footer button')].find(x=>x.textContent==='적용').click();document.querySelector('#settings-tab-cache').click();true`);
  await wait(`document.querySelector('#settings-panel-cache:not([hidden])')`);
  await command('Emulation.setDeviceMetricsOverride',{width:360,height:600,deviceScaleFactor:1,mobile:false});
  const compact=await inspect();
  if(compact.left<0||compact.right>360||compact.bottom>600) throw Error('Compact settings clipped: '+JSON.stringify(compact));
  await evaluate(`document.querySelector('button[title="설정"]').focus();true`);
  if(!(await inspect()).focus) throw Error('Focus escaped modal');
  await evaluate(`document.querySelector('#settings-tab-appearance').click();[...document.querySelectorAll('.theme-card')].find(x=>x.textContent.includes('옥빛')).click();true`);
  const shotDir = fileURLToPath(new URL('../../.cache/', import.meta.url));
  mkdirSync(shotDir, { recursive: true });
  writeFileSync(join(shotDir, 'settings-dialog-compact.png'),Buffer.from((await command('Page.captureScreenshot',{format:'png'})).data,'base64'));
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await wait(`!document.querySelector('.settings-dialog')`);
  // Focus returns on the next frame after the dialog unmounts.
  try{await wait(`document.activeElement.matches('button[title="설정"]')`);}catch{throw Error('Settings did not restore focus');}
  await evaluate(`document.querySelector('button[title="설정"]').click();true`);
  await wait(`document.querySelector('.settings-dialog')?.open`);
  await command('Input.dispatchMouseEvent',{type:'mousePressed',x:5,y:5,button:'left',clickCount:1});
  await command('Input.dispatchMouseEvent',{type:'mouseReleased',x:5,y:5,button:'left',clickCount:1});
  await wait(`!document.querySelector('.settings-dialog')`);
  // The harness turns off the first-run setup wizard (TILES_EXPLORER_NO_SETUP_WIZARD); settings still open it.
  if(await evaluate(`Boolean(document.querySelector('.setup-wizard'))`)) throw Error('Setup wizard opened under the test harness');
  await evaluate(`document.querySelector('button[title="설정"]').click();true`);
  await wait(`document.querySelector('.settings-dialog')?.open`);
  await evaluate(`document.querySelector('#settings-tab-general').click();true`);
  const themeBefore=await evaluate(`document.querySelector('.app-shell').dataset.theme`);
  await evaluate(`document.querySelector('.setup-wizard-launch').click();true`);
  await wait(`document.querySelector('.setup-wizard')?.open&&!document.querySelector('.settings-dialog')&&document.querySelector('.setup-wizard').contains(document.activeElement)`);
  await evaluate(`[...document.querySelectorAll('.setup-wizard .theme-card')].find(x=>!x.classList.contains('active')).click();true`);
  await wait(`document.querySelector('.app-shell').dataset.theme!==${JSON.stringify(themeBefore)}`);
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  try{await wait(`!document.querySelector('.setup-wizard')&&document.querySelector('.app-shell').dataset.theme===${JSON.stringify(themeBefore)}`);}catch{throw Error('Escape did not skip the reopened setup wizard');}
  console.log('PASS settings modal, four tabs, no font picker, single scroll, 200% scale/apply, compact viewport, focus trap and Escape restore, setup wizard reopen and skip');
} finally {socket.close();}
