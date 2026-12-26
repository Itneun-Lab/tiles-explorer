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
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const out = process.env.DOCK_OUT;
const pane = path => ({ id: 'p0', type: 'folder', path, rowStart: 0, colStart: 0, rowSpan: 1, colSpan: 2 });
const tab = (id, name, path, groupId) => ({ id, name, renamed: true, splitChosen: true, ...(groupId ? { groupId } : {}), layout: { version: 3, split: '1x2', panes: [pane(path)], nextPaneId: 1 } });
const seed = JSON.stringify({ version: 1, tabs: [tab('t0', '문서', String.raw`C:\Users`), tab('t1', 'tauri-lab', String.raw`D:\github\tauri-lab`), tab('t2', 'Downloads', String.raw`C:\Windows`, 'g1'), tab('t3', '사진 정리', String.raw`C:\Windows\Web`, 'g1'), tab('t4', 'product-forcedb', String.raw`C:\Windows\System32`)], groups: [{ id: 'g1', name: '업무', color: 'blue', collapsed: false }], activeTabId: 't1', recent: [], nextTabId: 5 });
await command('Page.enable');
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});localStorage.setItem('tiles-explorer:workspaceRailCollapsed','1');localStorage.setItem('tiles-explorer:theme',${JSON.stringify(process.env.DOCK_THEME ?? '')});}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
await command('Emulation.setDeviceMetricsOverride', { width: 900, height: 560, deviceScaleFactor: 2, mobile: false });
await wait(`document.querySelector('.tab-rail-dock')`); await new Promise(r => setTimeout(r, 1500));
const pause = ms => new Promise(r => setTimeout(r, ms));
const shot = async name => { if (out) writeFileSync(join(out, name + '.png'), Buffer.from((await command('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 520, height: 560, scale: 1 } })).data, 'base64')); };
const state = () => evaluate(`(() => { const d = document.querySelector('.tab-rail-dock'), b = d.querySelector('.tab-bar'), p = document.querySelector('.pane-cell').getBoundingClientRect(); return { dock: Math.round(d.getBoundingClientRect().width), peek: d.hasAttribute('data-peek'), visible: getComputedStyle(b).visibility, barLeft: Math.round(b.getBoundingClientRect().left), paneLeft: Math.round(p.left) }; })()`);
const checks = [];
const s0 = await state(); await shot('dock-closed'); checks.push(['closed: thin strip, list hidden', s0.dock >= 14 && s0.dock <= 18 && !s0.peek && s0.visible === 'hidden']);
const mid = await evaluate(`(() => { const r = document.querySelector('.tab-rail-handle').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
await command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...mid }); await pause(500);
const s1 = await state(); await shot('dock-peek'); checks.push(['hover opens overlay without moving panes', s1.peek && s1.visible === 'visible' && s1.barLeft === 0 && s1.paneLeft === s0.paneLeft]);
// Collapsed workspace rail = thin edge strip; hover/drag/handle opens the list as an overlay.
// Move onto a tab in the overlay and click it: overlay stays while hovered, tab switches.
const t4 = await evaluate(`(() => { const r = document.querySelector('[data-tab-id="t4"]').getBoundingClientRect(); return { x: r.x + 30, y: r.y + r.height / 2 }; })()`);
for (let i = 1; i <= 6; i++) { await command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mid.x + (t4.x - mid.x) * i / 6, y: mid.y + (t4.y - mid.y) * i / 6 }); await pause(20); }
await command('Input.dispatchMouseEvent', { type: 'mousePressed', ...t4, button: 'left', clickCount: 1 }); await command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...t4, button: 'left', clickCount: 1 });
await pause(300);
checks.push(['clicking a tab in the overlay switches tabs', await evaluate(`document.querySelector('[data-tab-id="t4"]').getAttribute('aria-selected') === 'true'`) && (await state()).peek]);
// Leave to the workspace: overlay closes.
await command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 600, y: 300 }); await pause(700);
const s2 = await state(); await shot('dock-left'); checks.push(['leaving closes overlay and returns focus to the workspace', !s2.peek && await evaluate(`!document.querySelector('.tab-rail-dock').contains(document.activeElement) && document.activeElement !== document.body`)]);
// Keyboard: handle opens and focuses the active tab; Escape closes.
await evaluate(`document.querySelector('.tab-rail-handle').focus(); document.querySelector('.tab-rail-handle').click(); true`); await pause(300);
checks.push(['handle click opens and focuses active tab', (await state()).peek && await evaluate(`document.activeElement?.dataset?.tabId === 't4'`)]);
await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await pause(400);
checks.push(['Escape closes overlay', !(await state()).peek]);
// Pin: "항상 표시" expands the rail back to normal layout.
await evaluate(`document.querySelector('.tab-rail-handle').click(); true`); await pause(300);
await evaluate(`document.querySelector('[aria-label="탭 영역 펼치기"]').click(); true`); await pause(400);
checks.push(['항상 표시 restores the normal rail', await evaluate(`!document.querySelector('.tab-rail-dock') && document.querySelector('.tab-bar-vertical').getBoundingClientRect().width > 150 && localStorage.getItem('tiles-explorer:workspaceRailCollapsed') === '0'`)]);
for (const [label, ok] of checks) console.log((ok ? 'PASS ' : 'FAIL ') + label);
console.log('STATE', JSON.stringify({ s0, s1, s2 }));
socket.close();
if (checks.some(([, ok]) => !ok)) throw Error('rail dock checks failed');
