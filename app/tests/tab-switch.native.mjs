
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

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// Switching back to an open tab must not paint an empty viewer/list for a frame
// (hidden tabs are display:none; virtualizers used to drop every row while hidden).
// TAB_SWITCH_VERBOSE=1 prints every frame; TAB_SWITCH_OUT=<dir> saves screenshots.
const cache = fileURLToPath(new URL('../../.cache/', import.meta.url)); mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'tab-switch-'));
const json = join(folder, 'data.json'); writeFileSync(json, '{\n  "alpha": 1\n}\n');
const pane = (id, type, path, col) => ({ id, type, path, rowStart: 0, colStart: col, rowSpan: 1, colSpan: 1 });
const tab = (id, name, panes) => ({ id, name, renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes, nextPaneId: 2 } });
const seed = JSON.stringify({ version: 1, tabs: [tab('t0', 'TabA', [pane('p0', 'folder', folder, 0), pane('p1', 'view', json, 1)]), tab('t1', 'TabB', [pane('p0', 'folder', folder, 0), pane('p1', 'view', json, 1)])], activeTabId: 't0', recent: [], nextTabId: 2 });
await command('Page.enable');
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
await wait(`document.querySelector('.tab-content[data-active="true"] .view-pane')`);
await new Promise(r => setTimeout(r, 2500));
console.log('VIEW', await evaluate(`document.querySelector('.tab-content[data-active="true"] .view-pane').innerText.replace(/\s+/g,' ').slice(0,200)`));
const out = process.env.TAB_SWITCH_OUT;
const shot = async name => { if (!out) return; const { data } = await command('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(out, name + '.png'), Buffer.from(data, 'base64')); };
await shot('initial');
const sampler = `new Promise(resolve => {
  const frames = []; const start = performance.now();
  const label = n => n.nodeType === 1 ? (typeof n.className === 'string' && n.className ? n.className : n.nodeName).slice(0, 40) : n.nodeName;
  const mo = new MutationObserver(list => { for (const m of list) frames.push({ t: Math.round(performance.now() - start), m: label(m.target) + ':' + m.type + (m.attributeName ? '.' + m.attributeName : '') + (m.addedNodes.length ? ' +' + [...m.addedNodes].map(label).join('|') : '') + (m.removedNodes.length ? ' -' + [...m.removedNodes].map(label).join('|') : '') }); });
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  const tick = () => { const view = document.querySelector('.tab-content[data-active="true"] .view-pane'); frames.push({ t: Math.round(performance.now() - start), view: (view?.innerText ?? '<none>').replace(/\s+/g, ' ').slice(-40), h: view ? Math.round(view.getBoundingClientRect().height) : -1 }); if (performance.now() - start < 600) requestAnimationFrame(tick); else { mo.disconnect(); resolve(frames); } };
  tick();
})`;
const center = name => evaluate(`(() => { const r = [...document.querySelectorAll('.tab-item')].find(t => t.textContent.includes(${JSON.stringify(name)})).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
// The first visit mounts tab B; later switches must reuse what was rendered.
const failures = [];
for (const [index, name] of ['TabB', 'TabA', 'TabB', 'TabA'].entries()) {
  const { x, y } = await center(name);
  const pending = evaluate(sampler);
  await new Promise(r => setTimeout(r, 50));
  await command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  const frames = await pending;
  if (process.env.TAB_SWITCH_VERBOSE) { console.log('SWITCH ' + name); for (const f of frames) console.log('  ' + JSON.stringify(f)); }
  if (index === 0) continue;
  const blank = frames.filter(f => f.view !== undefined && !f.view.includes('alpha'));
  const dropped = frames.filter(f => f.m && /-fe-list-row/.test(f.m));
  if (blank.length) failures.push(`${name}: JSON viewer painted ${blank.length} frame(s) without content`);
  if (dropped.length) failures.push(`${name}: file list removed rows ${dropped.length} time(s)`);
}
await shot('after');
socket.close();
try { rmSync(folder, { recursive: true, force: true }); } catch {}
if (failures.length) throw Error(failures.join('\n'));
console.log('PASS tab switch keeps rendered viewer and list content (3 repeat switches)');
