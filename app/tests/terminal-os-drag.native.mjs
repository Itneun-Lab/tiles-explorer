if(process.env.NATIVE_QA_INTERACTIVE!=='1')throw Error('This test moves the real mouse. Pass --interactive while the PC is unlocked and idle.');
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
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
// Real OS mouse: while a TUI has mouse tracking on (claude/codex), a left drag must select
// terminal text and must not reach the program.
const cache = fileURLToPath(new URL('../../.cache/', import.meta.url)); mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'terminal-os-drag-'));
const helper = fileURLToPath(new URL('./helpers/windowsDrag.ps1', import.meta.url));
const ps = (...args) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, '-AppPid', process.env.NATIVE_QA_APP_PID, '-Folder', folder, ...args.map(String)], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const pane = (id, type, path, col) => ({ id, type, path, rowStart: 0, colStart: col, rowSpan: 1, colSpan: 1 });
const seed = JSON.stringify({ version: 1, tabs: [{ id: 't0', name: 't0', renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes: [pane('p0', 'folder', folder, 0), pane('p1', 'cmd', folder, 1)], nextPaneId: 2 } }], activeTabId: 't0', recent: [], nextTabId: 1 });
await command('Page.enable');
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
const pause = ms => new Promise(r => setTimeout(r, ms));
const active = `document.querySelector('.tab-content[data-active="true"]')`;
const origin = JSON.parse(ps('-Action', 'AppArrange', '-AppWidth', 1300));
await wait(`${active}?.querySelector('.xterm-rows')?.textContent.includes('>')`);
await pause(1500);
const typeCmd = async text => { await evaluate(`(() => { ${active}.querySelector('.xterm').click(); return true; })()`); for (const ch of text) await command('Input.insertText', { text: ch }); await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); };
for (let i = 0; i < 4; i++) { await typeCmd(`echo line${i} alpha beta gamma delta epsilon zeta eta theta`); await pause(400); }
const received = join(folder, 'received.log');
writeFileSync(join(folder, 'tracking.js'), "const fs=require('fs');process.stdin.setRawMode(true);process.stdin.resume();process.stdin.on('data',d=>fs.appendFileSync('received.log',d));process.stdout.write('\\x1b[?1003h\\x1b[?1006h');setInterval(() => process.stdout.write('\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h'), 50); setTimeout(()=>process.exit(0),60000);");
await typeCmd('node tracking.js'); await wait(`${active}.querySelector('.xterm').classList.contains('enable-mouse-events')`);
const screenPoint = (word, dx) => evaluate(`(() => { const s = ${active}.querySelector('.xterm-screen').getBoundingClientRect(); const r = [...${active}.querySelectorAll('.xterm-rows > div')].find(r => r.textContent.startsWith(${JSON.stringify(word)})).getBoundingClientRect(); return { x: Math.round(${origin.clientX} + (s.x + ${dx}) * devicePixelRatio), y: Math.round(${origin.clientY} + (r.y + r.height / 2) * devicePixelRatio) }; })()`);
const selCount = () => evaluate(`${active}.querySelectorAll('.xterm-selection div').length`);
const drag = (a, b) => ps('-Action', 'AppDrag', '-FromX', a.x, '-FromY', a.y, '-ToX', b.x, '-ToY', b.y);
const report = {};
drag(await screenPoint('line0', 4), await screenPoint('line2', 220));
report.multiRow = [await selCount(), (await pause(1200), await selCount())];
if (process.env.TERMINAL_SHOT) { const { data } = await command('Page.captureScreenshot', { format: 'png' }); writeFileSync(process.env.TERMINAL_SHOT, Buffer.from(data, 'base64')); }
drag(await screenPoint('line3', 4), await screenPoint('line3', 260));
report.singleRow = [await selCount(), (await pause(1200), await selCount())];
report.programSaw = existsSync(received) ? JSON.stringify(readFileSync(received, 'utf8')).slice(0, 200) : '';
console.log('OS DRAG', JSON.stringify(report));
socket.close(); try { rmSync(folder, { recursive: true, force: true }); } catch {}
if (!report.multiRow.every(Boolean) || !report.singleRow.every(Boolean)) throw Error('real mouse drag did not select terminal text: ' + JSON.stringify(report));
if (/\[<0;/.test(report.programSaw)) throw Error('left drag leaked to the running program: ' + report.programSaw);
console.log('PASS real mouse drag selects terminal text while mouse tracking is on');
