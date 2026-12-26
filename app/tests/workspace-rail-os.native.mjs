if (process.env.NATIVE_QA_INTERACTIVE !== '1') throw Error('This test moves the real mouse. Pass --interactive while the PC is unlocked and idle (or run it in Windows Sandbox).');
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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
// Collapsed workspace rail with the REAL OS cursor (CDP mouse events skip Windows hit-testing,
// WebView2 focus and the real enter/leave sequence): hovering the 16px edge strip opens the list,
// clicking a tab in it switches tabs, and leaving closes it again.
const cache = fileURLToPath(new URL('../../.cache/', import.meta.url)); mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'rail-os-'));
const helper = fileURLToPath(new URL('./helpers/windowsDrag.ps1', import.meta.url));
const ps = (...args) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, '-AppPid', process.env.NATIVE_QA_APP_PID, '-Folder', folder, ...args.map(String)], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const pane = path => ({ id: 'p0', type: 'folder', path, rowStart: 0, colStart: 0, rowSpan: 1, colSpan: 2 });
const tab = (id, name, groupId) => ({ id, name, renamed: true, splitChosen: true, ...(groupId ? { groupId } : {}), layout: { version: 3, split: '1x2', panes: [pane(folder)], nextPaneId: 1 } });
const seed = JSON.stringify({ version: 1, tabs: [tab('t0', '문서'), tab('t1', '작업'), tab('t2', '다운로드', 'g1'), tab('t3', '사진', 'g1'), tab('t4', '마지막')], groups: [{ id: 'g1', name: '업무', color: 'blue', collapsed: false }], activeTabId: 't1', recent: [], nextTabId: 5 });
await command('Page.enable');
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});localStorage.setItem('tiles-explorer:workspaceRailCollapsed','1');}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
const pause = ms => new Promise(r => setTimeout(r, ms));
const origin = JSON.parse(ps('-Action', 'AppArrange', '-AppWidth', 1300));
await wait(`document.querySelector('.tab-rail-dock')`); await pause(1200);
// Client (CSS px) -> screen px.
const toScreen = ({ x, y }) => evaluate(`({ x: Math.round(${origin.clientX} + ${x} * devicePixelRatio), y: Math.round(${origin.clientY} + ${y} * devicePixelRatio) })`);
const rectCenter = (selector, dx) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: ${dx === undefined ? 'r.x + r.width / 2' : `r.x + ${dx}`}, y: r.y + r.height / 2 }; })()`);
const state = () => evaluate(`(() => { const d = document.querySelector('.tab-rail-dock'); if (!d) return null; const b = d.querySelector('.tab-bar'); return { dock: Math.round(d.getBoundingClientRect().width), peek: d.hasAttribute('data-peek'), visible: getComputedStyle(b).visibility, hover: d.matches(':hover') }; })()`);
const move = async (from, to) => ps('-Action', 'AppMove', '-FromX', from.x, '-FromY', from.y, '-ToX', to.x, '-ToY', to.y);
const click = async at => ps('-Action', 'AppDrag', '-FromX', at.x, '-FromY', at.y, '-ToX', at.x, '-ToY', at.y);
const shot = async name => { if (process.env.RAIL_SHOT_DIR) writeFileSync(join(process.env.RAIL_SHOT_DIR, name + '.png'), Buffer.from((await command('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };
const checks = [];
const workspace = await toScreen({ x: 600, y: 300 });
const s0 = await state(); await shot('rail-os-0-closed');
checks.push(['closed: 16px strip, list hidden', s0 && s0.dock >= 14 && s0.dock <= 18 && !s0.peek && s0.visible === 'hidden']);
// 1) Real cursor glides from the workspace onto the strip (its middle, 8px from the edge).
const strip = await toScreen(await rectCenter('.tab-rail-dock', 8));
await move(workspace, strip); await pause(600);
const s1 = await state(); await shot('rail-os-1-hover');
checks.push(['real hover on strip opens the list', s1.peek && s1.visible === 'visible']);
// 2) Into the list and click a tab with the real mouse.
const t4 = await toScreen(await rectCenter('[data-tab-id="t4"]', 40));
await move(strip, t4); await pause(200);
checks.push(['list stays open while the pointer is over it', (await state()).peek]);
await click(t4); await pause(400);
checks.push(['real click on a tab switches tabs', await evaluate(`document.querySelector('[data-tab-id="t4"]').getAttribute('aria-selected') === 'true'`)]);
checks.push(['list stays open right after the click', (await state()).peek]);
// 3) Leave to the workspace: list closes and focus is not stranded inside the hidden list.
await move(t4, workspace); await pause(900);
const s3 = await state(); await shot('rail-os-3-left');
checks.push(['leaving closes the list', !s3.peek && s3.visible === 'hidden']);
checks.push(['focus returns to the workspace', await evaluate(`!document.querySelector('.tab-rail-dock').contains(document.activeElement) && document.activeElement !== document.body`)]);
// 4) The outermost pixel column of the window (where a fast flick to the screen edge lands) also opens it.
const edge = await toScreen(await rectCenter('.tab-rail-dock', 0.5));
await move(workspace, edge); await pause(600);
checks.push(['outermost pixel column opens the list', (await state()).peek]);
await move(edge, workspace); await pause(900);
// 5) Just right of the strip does not open it (the strip is not wider than it looks).
const outside = await toScreen(await rectCenter('.tab-rail-dock', s0.dock + 6));
await move(workspace, outside); await pause(700);
checks.push(['pointer just right of the strip leaves it closed', !(await state()).peek]);
// 6) Opened list -> "탭 접기" is not here; pin with 항상 표시, then 탭 접기 with the real mouse:
//    right after collapsing the list must not pop back open under the still pointer.
await move(outside, strip); await pause(600);
const pin = await toScreen(await rectCenter('[aria-label="탭 영역 펼치기"]'));
await move(strip, pin); await click(pin); await pause(500);
checks.push(['항상 표시 pins the rail', await evaluate(`!document.querySelector('.tab-rail-dock') && localStorage.getItem('tiles-explorer:workspaceRailCollapsed') === '0'`)]);
const fold = await toScreen(await rectCenter('[aria-label="탭 영역 접기"]'));
await move(pin, fold); await click(fold); await pause(900);
const s6 = await state(); await shot('rail-os-6-folded');
checks.push(['탭 접기 collapses and the list does not re-open under the pointer', s6 && !s6.peek]);
for (const [label, ok] of checks) console.log((ok ? 'PASS ' : 'FAIL ') + label);
console.log('STATE', JSON.stringify({ origin, s0, s1, s3, s6 }));
socket.close(); try { rmSync(folder, { recursive: true, force: true }); } catch {}
if (checks.some(([, ok]) => !ok)) throw Error('real-mouse rail checks failed');
