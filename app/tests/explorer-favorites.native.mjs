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

const {rmdirSync}=await import('node:fs');
const fixtures=[];
try {
  // Favorites mirror Windows Quick Access, so use whichever known folders this PC has pinned.
  await wait(`document.querySelector('.fe-tree-node[data-tree-favorite]')`);
  const root=`document.querySelector('.fe-root')`;
  const pinned=await evaluate(`['Documents','Desktop','Downloads','Videos','Pictures'].filter(s=>${root}.querySelector('.fe-tree-node[data-tree-favorite][data-tree-path$="'+s+'"]'))`);
  if(!pinned.length) throw Error('No known folder is pinned in Quick Access on this PC');
  for (const suffix of pinned.slice(0,2)) {
  const favorite=`${root}.querySelector('.fe-tree-node[data-tree-favorite][data-tree-path$="${suffix}"]')`;
  await wait(favorite);
  const documents=await evaluate(`${favorite}.dataset.treePath`);
  const name=`tiles-favorite-qa-${Date.now()}`;
  const fixture=join(documents,name); mkdirSync(join(fixture,'Nested'),{recursive:true}); fixtures.push(fixture);
  const drive=documents.slice(0,3);
  const driveNode=`[...${root}.querySelectorAll('.fe-tree-node:not([data-tree-favorite])')].find(el=>el.dataset.treePath.toLowerCase()===${JSON.stringify(drive.toLowerCase())})`;
  const children=()=>evaluate(`(${driveNode}).parentElement.querySelectorAll('.fe-tree-node').length-1`);
  if(await children()!==0) await evaluate(`(${driveNode}).querySelector('.fe-tree-toggle').click();true`);
  await wait(`(${driveNode}).parentElement.querySelectorAll('.fe-tree-node').length===1`);
  await evaluate(`${favorite}.click();true`);
  await wait(`[...${root}.querySelectorAll('.fe-file-name')].some(el=>el.textContent===${JSON.stringify(name)})`);
  await evaluate(`[...${root}.querySelectorAll('.fe-list-row')].find(el=>el.querySelector('.fe-file-name')?.textContent===${JSON.stringify(name)}).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));true`);
  await wait(`[...${root}.querySelectorAll('.fe-file-name')].some(el=>el.textContent==='Nested')`);
  await new Promise(resolve=>setTimeout(resolve,500));
  await evaluate(`${root}.querySelector('.fe-nav-btn[title="뒤로"]').click();true`);
  await wait(`${favorite}.classList.contains('fe-selected')`);
  await new Promise(resolve=>setTimeout(resolve,500));
  const count=await children();
  console.log('Drive descendants after favorite -> child -> back:',count);
  if(count!==0) throw Error('Favorite browsing expanded the corresponding drive branch');
  await evaluate(`(${driveNode}).querySelector('.fe-tree-toggle').click();true`);
  await wait(`(${driveNode}).parentElement.querySelectorAll('.fe-tree-node').length>1`);
  console.log('PASS favorite child/back does not auto-expand drive; explicit toggle still works');
  }
} finally {socket.close();for(const folder of fixtures){rmdirSync(join(folder,'Nested'));rmdirSync(folder);}}
