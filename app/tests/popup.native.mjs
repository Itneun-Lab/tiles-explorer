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
// Popups close with Esc in the real app, only the topmost one closes, and focus/selection survive.
const cache = fileURLToPath(new URL('../../.cache/', import.meta.url)); mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'popup-native-'));
writeFileSync(join(folder, 'alpha.txt'), 'a'); writeFileSync(join(folder, 'beta.txt'), 'b');
const pane = (id, type, path, col) => ({ id, type, path, rowStart: 0, colStart: col, rowSpan: 1, colSpan: 1 });
const seed = JSON.stringify({ version: 1, tabs: [{ id: 't0', name: 'P', renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes: [pane('p0', 'folder', folder, 0), pane('p1', 'view', join(folder, 'alpha.txt'), 1)], nextPaneId: 2 } }], activeTabId: 't0', recent: [], nextTabId: 1 });
await command('Page.enable');
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
const row = name => `[...document.querySelectorAll('.fe-root [data-index],.fe-root [data-idx]')].find(r => r.textContent.includes(${JSON.stringify(name)}))`;
await wait(row('alpha.txt'));
const checks = [];
const check = (ok, label) => { if (!ok) throw Error('FAIL ' + label); checks.push(label); console.log('PASS ' + label); };
const center = async sel => evaluate(`(() => { const r = (${sel}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
const click = async (sel, button = 'left') => { const { x, y } = await center(sel); await command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 }); await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 }); };
const keys = { Escape: 27, Enter: 13 };
const press = async (key, modifiers = 0) => { const typed = key === 'Enter' && !modifiers; await command('Input.dispatchKeyEvent', { type: typed ? 'keyDown' : 'rawKeyDown', key, code: key, windowsVirtualKeyCode: keys[key], modifiers, ...(typed ? { text: '\r', unmodifiedText: '\r' } : {}) }); await command('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: keys[key], modifiers }); };
const pause = ms => new Promise(r => setTimeout(r, ms));
const selected = () => evaluate(`[...document.querySelectorAll('.fe-root .fe-file-list .fe-selected')].map(r => r.textContent.trim()).join('|')`);
try {
  await click(row('beta.txt')); await pause(200);
  const before = await selected();
  check(before.includes('beta.txt'), 'beta.txt selected');
  // Alt+Enter → properties → Esc
  await press('Enter', 1); await wait(`document.querySelector('[role="dialog"][aria-modal="true"]')`);
  check(await evaluate(`document.querySelector('[role="dialog"]').contains(document.activeElement)`), 'properties dialog takes focus');
  await press('Escape'); await pause(200);
  check(!(await evaluate(`!!document.querySelector('[role="dialog"]')`)), 'Esc closes properties');
  check(await evaluate(`!!document.activeElement?.closest('.fe-file-list')`), 'focus returns to the file list');
  check((await selected()) === before, 'selection unchanged after Esc');
  // Enter on the 확인 button closes without opening the file underneath
  await press('Enter', 1); await wait(`document.querySelector('[role="dialog"]')`);
  await press('Enter'); await pause(300);
  check(!(await evaluate(`!!document.querySelector('[role="dialog"]')`)), 'Enter on 확인 closes properties');
  check((await selected()) === before, 'Enter did not change selection');
  // The explorer's right-click menu is always the Windows shell menu (no app-made menu to
  // check here); a real right-click would open a native popup this harness cannot close.
  // Viewer pane ⋮ menu → Esc
  await click(`[...document.querySelectorAll('.view-pane .pane-action-btn')].pop()`); await wait(`document.querySelector('.pane-action-menu')`);
  await press('Escape'); await pause(200);
  check(!(await evaluate(`!!document.querySelector('.pane-action-menu')`)), 'Esc closes the pane menu');
  // Settings dialog → Esc
  await click(`document.querySelector('.title-settings-btn')`); await wait(`document.querySelector('.settings-dialog,[aria-label*="설정"][role="dialog"]')`);
  await press('Escape'); await pause(200);
  check(!(await evaluate(`!!document.querySelector('.settings-dialog,[aria-label*="설정"][role="dialog"]')`)), 'Esc closes settings');
  check(await evaluate(`document.activeElement !== document.body`), 'focus is not left on body');
  console.log(`PASS popup native: ${checks.length} checks`);
} finally { socket.close(); try { rmSync(folder, { recursive: true, force: true }); } catch {} }
