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
const cache = fileURLToPath(new URL('../../.cache/', import.meta.url));
mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'explorer-actions-'));
mkdirSync(join(folder, 'Alpha', 'Nested'), { recursive: true });
mkdirSync(join(folder, 'Existing')); mkdirSync(join(folder, 'Source'));
const source = join(folder, 'Source', 'outside.txt'); writeFileSync(source, 'external copy test');
const source2 = join(folder, 'Source', 'tree-drop.txt'); writeFileSync(source2, 'external tree copy test');

try {
  await wait(`${first}?.querySelector('.fe-file-list')`);
  await wait(`${first}?.querySelector('.fe-breadcrumb-btn')?.textContent === '내 PC' && ${first}?.querySelectorAll('.fe-breadcrumb-btn').length > 1`);
  await key(first, 'l', { ctrlKey: true });
  await wait(`${first}.querySelector('.fe-address-input')`);
  await input(`${first}.querySelector('.fe-address-input')`, folder);
  await key(`${first}.querySelector('.fe-address-input')`, 'Enter');
  await wait(`[...${first}.querySelectorAll('.fe-file-name')].some(el => el.textContent === 'Alpha')`);
  await wait(treeNode(folder));
  await evaluate(`(${treeNode(folder)}).querySelector('.fe-tree-toggle').click(); true`);
  const alpha = join(folder, 'Alpha');
  await wait(treeNode(alpha));
  await evaluate(`(${treeNode(alpha)}).click(); true`);
  await key(treeNode(alpha), 'ArrowRight');
  await wait(treeNode(join(alpha, 'Nested')));
  await key(treeNode(alpha), 'F2');
  await wait(`${first}.querySelector('.fe-tree-rename-input')`);
  await input(`${first}.querySelector('.fe-tree-rename-input')`, 'Beta');
  await key(`${first}.querySelector('.fe-tree-rename-input')`, 'Enter');
  const beta = join(folder, 'Beta');
  await wait(treeNode(beta));
  await wait(`[...${first}.querySelectorAll('.fe-breadcrumb-btn')].some(el => el.textContent === 'Beta')`);
  await wait(treeNode(join(beta, 'Nested')));
  await wait(`document.activeElement?.dataset.treePath?.toLowerCase() === ${JSON.stringify(beta.toLowerCase())}`);
  if (existsSync(alpha) || !existsSync(beta)) throw Error('Tree rename did not update the filesystem');
  await key(first, 'ArrowUp', { altKey: true });
  await wait(`[...${first}.querySelectorAll('.fe-file-name')].some(el => el.textContent === 'Beta')`);
  await evaluate(`([...${first}.querySelectorAll('.fe-list-row')].find(el => el.querySelector('.fe-file-name')?.textContent === 'Beta')).click(); ${first}.querySelector('.fe-file-list').focus(); true`);
  await key(`${first}.querySelector('.fe-file-list')`, 'F2');
  await wait(`${first}.querySelector('.fe-rename-input')`);
  await input(`${first}.querySelector('.fe-rename-input')`, 'Gamma');
  await key(`${first}.querySelector('.fe-rename-input')`, 'Enter');
  const gamma = join(folder, 'Gamma');
  await wait(treeNode(gamma));
  await wait(treeNode(join(gamma, 'Nested')));
  await wait(`document.activeElement === ${first}.querySelector('.fe-file-list')`);
  if (existsSync(beta) || !existsSync(gamma)) throw Error('List rename did not update the tree/filesystem');
  console.log('PASS tree F2 rename, active path and expanded descendants; file-list rename updates the tree');

  renameSync(gamma, join(folder, 'OutsideRename'));
  await wait(treeNode(join(folder, 'OutsideRename')));
  renameSync(join(folder, 'OutsideRename'), gamma);
  await wait(treeNode(gamma));
  console.log('PASS folder-list refresh propagates filesystem changes to the tree');

  await evaluate(`(${treeNode(gamma)}).focus(); true`);
  await key(treeNode(gamma), 'F2');
  await wait(`${first}.querySelector('.fe-tree-rename-input')`);
  await input(`${first}.querySelector('.fe-tree-rename-input')`, 'Existing');
  await key(`${first}.querySelector('.fe-tree-rename-input')`, 'Enter');
  await wait(`${first}.querySelector('.fe-tree [role="alert"]')`);
  await key(`${first}.querySelector('.fe-tree-rename-input')`, 'Escape');
  await wait(`!${first}.querySelector('.fe-tree-rename-input')`);
  if (!existsSync(gamma) || !existsSync(join(folder, 'Existing'))) throw Error('Duplicate rename changed existing folders');
  console.log('PASS duplicate tree rename reports an error and Escape preserves both folders');

  const drop = async (selector, file) => {
    await evaluate(`(${selector}).scrollIntoView({ block: 'nearest', inline: 'nearest' }); true`);
    const position = await evaluate(`(() => { const r = (${selector}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const data = { items: [], files: [file], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await command('Input.dispatchDragEvent', { type, ...position, data });
  };
  await drop(`${first}.querySelector('.fe-file-list')`, source);
  for (let i = 0; i < 100 && !existsSync(join(folder, 'outside.txt')); i++) await new Promise(resolve => setTimeout(resolve, 100));
  if (!existsSync(join(folder, 'outside.txt')) || !existsSync(source) || readFileSync(join(folder, 'outside.txt'), 'utf8') !== 'external copy test') {
    throw Error('External file drop did not copy: ' + await evaluate(`${first}.querySelector('.fe-status')?.textContent`));
  }
  await wait(`!document.querySelector('.fe-modal-backdrop')`);
  await drop(treeNode(gamma), source2);
  for (let i = 0; i < 100 && !existsSync(join(gamma, 'tree-drop.txt')); i++) await new Promise(resolve => setTimeout(resolve, 100));
  if (!existsSync(join(gamma, 'tree-drop.txt')) || !existsSync(source2)) throw Error('External tree drop did not copy');
  console.log('PASS disk-backed external File drops copy into the file area and tree folder; original files remain');

  await wait(`!document.querySelector('.fe-modal-backdrop')`);

  await evaluate(`document.querySelector('button[title="설정"]').click(); true`);
  await wait(`document.querySelector('.tab-orientation-options')`);
  await evaluate(`[...document.querySelectorAll('.tab-orientation-options button')].find(button => button.textContent === '세로 탭').click(); true`);
  await wait(`document.querySelector('.tab-bar-vertical')`);
  await evaluate(`location.reload(); true`);
  await wait(`document.querySelector('.tab-bar-vertical')`);
  console.log('PASS vertical tab setting survives reload');
} finally { socket.close(); }
