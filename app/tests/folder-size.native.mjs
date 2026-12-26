import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Alt+Enter on a folder in the real app: the Properties dialog measures it (exact totals for a known
// tree), and closing the dialog mid-measure stops the Rust walk. The second part walks C:\Windows,
// read only, so it is meant for the test VM. Run with
// `node scripts/test-explorer-native.mjs --suite folder-size.native.mjs`.
if (process.env.NATIVE_QA_ISOLATED !== '1') throw Error('Use a disposable WebView2 profile for this functional test');
const port = Number(process.env.NATIVE_CDP_PORT ?? 9258);
let target;
// The app sometimes takes more than 10 s to start in a fresh VM.
for (let i = 0; i < 300 && !target; i++) {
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
const wait = async (expression, tries = 150) => { for (let i = 0; i < tries; i++) { if (await evaluate(`Boolean(${expression})`)) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw Error(`Timeout: ${expression}`); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const cache = fileURLToPath(new URL('../../.cache/', import.meta.url)); mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'folder-size-native-'));
const measured = join(folder, 'measured');
mkdirSync(join(measured, 'sub', 'deeper'), { recursive: true }); mkdirSync(join(measured, 'empty'));
writeFileSync(join(measured, 'a.bin'), Buffer.alloc(1000)); writeFileSync(join(measured, 'sub', 'b.bin'), Buffer.alloc(2000)); writeFileSync(join(measured, 'sub', 'deeper', 'c.bin'), Buffer.alloc(3000));
const pane = (paneId, path, col) => ({ id: paneId, type: 'folder', path, rowStart: 0, colStart: col, rowSpan: 1, colSpan: 1 });
const seed = JSON.stringify({ version: 1, tabs: [{ id: 't0', name: 'S', renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes: [pane('p0', folder, 0), pane('p1', 'C:\\', 1)], nextPaneId: 2 } }], activeTabId: 't0', recent: [], nextTabId: 1 });
await command('Page.enable');
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });

const row = (index, name) => `[...document.querySelectorAll('.fe-root')[${index}].querySelectorAll('[data-index],[data-idx]')].find(r => r.querySelector('.fe-file-name, .fe-tile-name, .fe-icon-name')?.textContent.trim() === ${JSON.stringify(name)})`;
const center = async sel => evaluate(`(() => { const r = (${sel}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
const click = async sel => { const { x, y } = await center(sel); await command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); };
const keys = { Escape: 27, Enter: 13 };
const press = async (key, modifiers = 0) => { await command('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: keys[key], modifiers }); await command('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: keys[key], modifiers }); };
const dialog = `document.querySelector('.fe-props-panel')`;
const dialogText = () => evaluate(`${dialog}?.textContent ?? ''`);
// Tauri's invoke can't be replaced, but it posts through window.fetch: log the folder-size requests,
// their arguments and when (and how) each one answered.
await evaluate(`(() => { const original = window.fetch.bind(window); window.__ipc = [];
  window.fetch = (input, init) => { const url = String(input?.url ?? input), match = url.match(/ipc\\.localhost\\/(measure_folder|cancel_folder_size)/), promise = original(input, init);
    if (match) { let args = null; try { args = JSON.parse(init.body); } catch {} const entry = { cmd: match[1], requestId: args?.requestId, path: args?.path, at: performance.now(), settled: null, response: null, text: null }; window.__ipc.push(entry);
      promise.then(response => { entry.settled = performance.now(); entry.response = response.headers.get('Tauri-Response'); response.clone().text().then(text => { entry.text = text; }); }, error => { entry.settled = performance.now(); entry.response = 'failed: ' + error; }); }
    return promise; }; return true; })()`);
const ipc = () => evaluate(`window.__ipc.map(entry => ({ ...entry }))`);
const checks = [];
const check = (ok, label) => { if (!ok) throw Error('FAIL ' + label); checks.push(label); console.log('PASS ' + label); };
try {
  // 1. A known tree: exact totals, nothing cancelled.
  await wait(row(0, 'measured'), 300);
  await click(row(0, 'measured')); await pause(200);
  await press('Enter', 1);
  await wait(`${dialog}?.textContent.includes('6,000 바이트') && !${dialog}.textContent.includes('계산 중')`);
  const known = await dialogText();
  check(known.includes('5.9 KB (6,000 바이트)') && known.includes('파일 3개, 폴더 3개'), 'measured folder: 5.9 KB (6,000 바이트), 파일 3개, 폴더 3개 — ' + known);
  writeFileSync(join(cache, 'folder-size-native.png'), Buffer.from((await command('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await press('Escape');
  await wait(`!${dialog}`);
  await pause(300);
  let log = await ipc();
  check(log.length === 1 && log[0].cmd === 'measure_folder' && log[0].path === measured && log[0].response === 'ok', 'one measure request (StrictMode included) answered ok: ' + JSON.stringify(log));
  check(!log.some(entry => entry.cmd === 'cancel_folder_size'), 'closing after the result sends no cancel');

  // 2. A big folder: live totals, then Esc stops the walk.
  await wait(row(1, 'Windows'), 300);
  await click(row(1, 'Windows')); await pause(200);
  await press('Enter', 1);
  await wait(`/(KB|MB|GB)/.test(${dialog}?.textContent ?? '') && ${dialog}.textContent.includes('계산 중')`, 100);
  const early = await dialogText();
  await wait(`${dialog}?.textContent !== ${JSON.stringify(early)}`, 30);
  const later = await dialogText();
  check(later.includes('계산 중') && later !== early, 'C:\\Windows: the totals grow while it measures');
  writeFileSync(join(cache, 'folder-size-native-running.png'), Buffer.from((await command('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  const escAt = await evaluate('performance.now()');
  await press('Escape');
  await wait(`!${dialog}`);
  await wait(`window.__ipc.filter(entry => entry.cmd === 'measure_folder')[1]?.settled != null`, 100);
  log = await ipc();
  const walk = log.filter(entry => entry.cmd === 'measure_folder')[1];
  const cancel = log.find(entry => entry.cmd === 'cancel_folder_size');
  if (walk.response === 'ok') throw Error('The C:\\Windows walk finished before Esc; the cancel was not exercised: ' + JSON.stringify(walk));
  check(/^C:\\{1,2}Windows$/i.test(walk.path ?? '') && cancel?.requestId === walk.requestId, 'Esc sends a cancel for that measurement: ' + JSON.stringify({ walk: walk.path, cancel }));
  check(walk.response === 'error' && /Cancelled/.test(walk.text ?? ''), 'the measurement ends as Cancelled: ' + JSON.stringify(walk));
  check(walk.settled - escAt < 1500, `the walk stops right away (${Math.round(walk.settled - escAt)} ms after Esc)`);
  check(await evaluate(`!!document.activeElement?.closest('.fe-file-list')`), 'focus returns to the file list');
  console.log(`PASS folder size native: ${checks.length} checks`);
} finally { socket.close(); try { rmSync(folder, { recursive: true, force: true }); } catch {} }
