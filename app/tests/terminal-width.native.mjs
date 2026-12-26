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
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// The PTY's column count must match what xterm draws, or long lines break early (ConPTY
// hard-wraps at its own width). TERMINAL_UI_SCALE=1.25 runs it under UI zoom.
// MSBuild's own console alignment also breaks Korean lines (it wraps by char count, not
// cell width) — that is MSBuild, avoided with `-clp:ForceNoAlign`, not a PTY-size problem.
// TERMINAL_REPRO='<command>' types a command and dumps the rows instead of testing.
// TERMINAL_DRAG=plain checks drag without mouse tracking (default: tracking on, like claude/codex).
const cache = fileURLToPath(new URL('../../.cache/', import.meta.url)); mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'terminal-width-'));
const pane = (id, type, path, col) => ({ id, type, path, rowStart: 0, colStart: col, rowSpan: 1, colSpan: 1 });
const tab = (id, panes, split) => ({ id, name: id, renamed: true, splitChosen: true, layout: { version: 3, split, panes, nextPaneId: panes.length } });
const seed = JSON.stringify({ version: 1, tabs: [tab('t0', [pane('p0', 'folder', folder, 0), pane('p1', 'cmd', folder, 1)], '1x2')], activeTabId: 't0', recent: [], nextTabId: 1 });
await command('Page.enable');
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});localStorage.setItem('tiles-explorer:uiScale',${JSON.stringify(process.env.TERMINAL_UI_SCALE ?? '1')});}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
const pause = ms => new Promise(r => setTimeout(r, ms));
const active = `document.querySelector('.tab-content[data-active="true"]')`;
await wait(`${active}?.querySelector('.xterm-rows')?.textContent.includes('>')`);
await pause(1500);
// xterm's drawn width: count cells in a row of the measure element.
const xtermCols = () => evaluate(`(() => { const s = ${active}.querySelector('.xterm-screen'); const m = ${active}.querySelector('.xterm-char-measure-element'); const w = m.getBoundingClientRect().width / (m.textContent.length || 1); return Math.floor(s.getBoundingClientRect().width / w); })()`);
const typeCmd = async text => { await evaluate(`(() => { const el = ${active}.querySelector('.xterm'); el.click(); return true; })()`); for (const ch of text) await command('Input.insertText', { text: ch }); await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); };
const ptyCols = async () => { await typeCmd('mode con'); await pause(1200); const text = await evaluate(`${active}.querySelector('.xterm-rows').innerText`); const m = [...text.matchAll(/(?:열|Columns)\s*:\s*(\d+)/g)].pop(); return m ? Number(m[1]) : null; };
if (process.env.TERMINAL_REPRO) {
  (await import('node:fs')).writeFileSync(join(folder, 'Repro.Long.Project.Name.csproj'), '<Project Sdk="No.Such.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
  await typeCmd(process.env.TERMINAL_REPRO); await pause(12000);
  const rows = await evaluate(`[...${active}.querySelectorAll('.xterm-rows > div')].map(r => r.textContent.replace(/\s+$/, '')).filter(Boolean)`);
  console.log('COLS', await xtermCols()); for (const r of rows) console.log('|' + r + '|');
  socket.close(); process.exit(0);
}
const results = [];
for (const label of ['split pane (first tab)', 'after window resize']) {
  if (label === 'after window resize') { await command('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false }); await pause(800); }
  const pty = await ptyCols(), drawn = await xtermCols();
  results.push(`${label}: pty=${pty} xterm≈${drawn}`); console.log(results.at(-1));
}
const bad = results.filter(r => { const [, p, x] = r.match(/pty=(\d+|null) xterm≈(\d+)/); return p === 'null' || Math.abs(Number(p) - Number(x)) > 1; });
if (bad.length) throw Error('PTY width does not match xterm:\n' + bad.join('\n'));
console.log('PASS terminal width matches PTY');
// Drag selection must work even while a TUI (claude/codex) has mouse tracking on.
const dragMode = process.env.TERMINAL_DRAG ?? 'tracking';
{
  // Like claude: any-event tracking (1003) + SGR, re-sent constantly (claude re-asserts it on redraw/focus).
  for (let i = 0; i < 4; i++) { await typeCmd(`echo line${i} alpha beta gamma delta epsilon zeta eta theta`); await pause(400); }
  if (dragMode === 'tracking') {
    (await import('node:fs')).writeFileSync(join(folder, 'tracking.js'), "process.stdin.setRawMode(true); process.stdin.resume(); process.stdout.write('\x1b[?1003h\x1b[?1006h'); setInterval(() => process.stdout.write('\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h'), 50); setTimeout(() => process.exit(0), 60000);");
    await typeCmd('node tracking.js'); await wait(`${active}.querySelector('.xterm').classList.contains('enable-mouse-events')`);
  }
  const rowGeo = word => evaluate(`(() => { const s = ${active}.querySelector('.xterm-screen').getBoundingClientRect(); const rows = [...${active}.querySelectorAll('.xterm-rows > div')]; const r = rows.find(r => r.textContent.startsWith(${JSON.stringify(word)})).getBoundingClientRect(); return { x: s.x, y: r.y + r.height / 2 }; })()`);
  const mouse = (type, x, y) => command('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'left' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const selCount = () => evaluate(`${active}.querySelectorAll('.xterm-selection div').length`);
  const drag = async (from, to, steps = 12) => { await mouse('mousePressed', from.x, from.y); await pause(120); for (let i = 1; i <= steps; i++) { await mouse('mouseMoved', from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps); await pause(16); } await mouse('mouseReleased', to.x, to.y); };
  const report = {};
  // 1) focus elsewhere first (file list), then drag across 3 rows in the terminal
  await evaluate(`document.querySelector('.fe-file-list')?.focus(); true`);
  const a1 = await rowGeo('line0'), a2 = await rowGeo('line2');
  await drag({ x: a1.x + 4, y: a1.y }, { x: a2.x + 200, y: a2.y });
  report.multiRowFromOtherPane = [await selCount(), (await pause(1500), await selCount())];
  // hovering afterwards (no button) must not clear the selection
  for (let i = 0; i < 6; i++) { await command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a2.x + 200 + i * 10, y: a2.y + 30, button: 'none', buttons: 0 }); await pause(16); }
  report.afterHover = await selCount();
  if (process.env.TERMINAL_SHOT) { const { data } = await command('Page.captureScreenshot', { format: 'png' }); (await import('node:fs')).writeFileSync(process.env.TERMINAL_SHOT, Buffer.from(data, 'base64')); }
  // 2) click once in terminal then drag within one row
  const b = await rowGeo('line3');
  await mouse('mousePressed', b.x + 300, b.y); await mouse('mouseReleased', b.x + 300, b.y); await pause(300);
  await drag({ x: b.x + 4, y: b.y }, { x: b.x + 250, y: b.y });
  report.afterClick = [await selCount(), (await pause(1500), await selCount())];
  report.focus = await evaluate(`document.activeElement?.className`);
  report.xtermClass = await evaluate(`${active}.querySelector('.xterm').className`);
  console.log('DRAG', JSON.stringify(report));
  if (!report.multiRowFromOtherPane.every(Boolean) || !report.afterHover || !report.afterClick.every(Boolean)) throw Error('terminal drag did not select text: ' + JSON.stringify(report));
  console.log(`PASS terminal drag selects text (${dragMode})`);
}
socket.close(); try { rmSync(folder, { recursive: true, force: true }); } catch {}
