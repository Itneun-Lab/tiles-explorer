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
  await wait(`[...document.querySelectorAll('.fe-root')].some(r=>r.querySelector('.fe-tree-node')&&r.querySelector('.fe-list-row'))`);
  // Several folder panes can exist; click and inspect inside one explorer only.
  const rootIndex=await evaluate(`[...document.querySelectorAll('.fe-root')].findIndex(r=>r.querySelector('.fe-tree-node')&&r.querySelector('.fe-list-row'))`);
  const qaRoot=`document.querySelectorAll('.fe-root')[${rootIndex}]`;
  const state=()=>evaluate(`(()=>{const root=${qaRoot};const tree=root.querySelector('.fe-tree-panel');const list=root.querySelector('.fe-file-list');return {active:document.activeElement.className,treeFocus:tree.matches(':focus-within'),treeShadow:getComputedStyle(tree).boxShadow,listFocus:list.matches(':focus-within'),listOutline:getComputedStyle(list).outlineWidth,paneFrame:(()=>{const cell=root.closest('.pane-cell'),s=getComputedStyle(cell),p=document.createElement('i');p.style.color='var(--w-accent)';cell.append(p);const accent=getComputedStyle(p).color;p.remove();return [s.borderTopColor,s.borderRightColor,s.borderBottomColor,s.borderLeftColor].every(c=>c===accent)})()}})()`);
  // `target`: a CSS selector inside the explorer, or a page expression that returns the element.
  async function click(target, element=`${qaRoot}?.querySelector(${JSON.stringify(target)})`) {
    const r=await evaluate(`(()=>{const el=${element};if(!el)throw Error('missing '+${JSON.stringify(target)}+' in root ${rootIndex}: '+JSON.stringify([...document.querySelectorAll('.fe-root')].map(r=>({tree:r.querySelectorAll('.fe-tree-node').length,rows:r.querySelectorAll('.fe-list-row').length,path:r.dataset.currentPath}))));const r=el.getBoundingClientRect();return {x:r.x+Math.min(30,r.width/2),y:r.y+r.height/2}})()`);
    await command('Input.dispatchMouseEvent',{type:'mousePressed',...r,button:'left',clickCount:1});
    await command('Input.dispatchMouseEvent',{type:'mouseReleased',...r,button:'left',clickCount:1});
  }
  // A drive node, not just the first node: that one can be an empty Desktop (a fresh VM), and the
  // list click below needs rows.
  await wait(`[...${qaRoot}.querySelectorAll('.fe-tree-node')].some(n=>/^[A-Za-z]:\\\\?$/.test(n.dataset.treePath??''))`);
  await click('drive tree node', `[...${qaRoot}.querySelectorAll('.fe-tree-node')].find(n=>/^[A-Za-z]:\\\\?$/.test(n.dataset.treePath??''))`);
  const treeState = await state();
  // v2 dropped the tree panel's focus shadow (the selected node shows focus); check focus only.
  if (!treeState.treeFocus || treeState.listFocus) throw Error('Tree click did not focus the tree: '+JSON.stringify(treeState));
  // Clicking a tree node navigates the list; wait for the new folder's rows before clicking one.
  await wait(`${qaRoot}.querySelector('.fe-list-row,.fe-list-virtual-row')`);
  await click('.fe-list-row,.fe-list-virtual-row');
  const result=await state();
  console.log('list clicked',result);
  if(!result.listFocus || result.treeFocus || result.treeShadow!=='none') throw Error('Focus frame remains on tree side after list click');
  // The focused folder pane is framed like any other pane (a terminal, a viewer): its border turns accent.
  if(!treeState.paneFrame || !result.paneFrame) throw Error('Focused folder pane has no pane frame: '+JSON.stringify({treeState,result}));
  console.log('PASS tree -> file list mouse focus moves inside one framed pane');
} finally {socket.close();}
