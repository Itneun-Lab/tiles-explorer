// ✕ sends the main window to the tray: the window hides, the process and its terminals keep running, a
// playing video stops, and launching the app again brings the same window back with the terminal caught up.
// With the setting off, ✕ closes as before (running-terminal confirmation).
// It uses the app's default WebView2 profile, as a user's launch does (single-instance only applies there),
// and starts and ends its own app processes, so it is for the test VM only:
//   set TRAY_QA_VM=1&& node app\tests\tray.native.mjs <tiles-explorer.exe> <clip.mp4>
// The executable must keep the name tiles-explorer.exe: one Enter is a real OS key press (helpers/windowsKeys.ps1
// refuses any other process), because a CDP key goes to the page's text caret even when focus sits on a button.
// TRAY_QA_HIDDEN_MS (default 60000) is how long the window stays in the tray.
// The clip: any H.264 MP4 with sound that plays long enough (the app no longer bundles FFmpeg; any build makes one):
//   ffmpeg -f lavfi -i testsrc=duration=40:size=320x240:rate=25 -f lavfi -i sine=frequency=440:duration=40 -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest clip.mp4
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.TRAY_QA_VM !== '1') throw Error('Test VM only: set TRAY_QA_VM=1 (uses the default app profile and ends the app)');
const [exeArg, clipArg] = process.argv.slice(2);
if (!exeArg || !clipArg) throw Error('Usage: node tray.native.mjs <tiles-explorer.exe> <clip.mp4>');
const exe = resolve(exeArg), clip = resolve(clipArg);
const hiddenMs = Number(process.env.TRAY_QA_HIDDEN_MS ?? 60000);
const keysScript = fileURLToPath(new URL('./helpers/windowsKeys.ps1', import.meta.url));
const pause = ms => new Promise(r => setTimeout(r, ms));
const port = await new Promise((ok, fail) => { const s = createServer(); s.once('error', fail); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, TILES_EXPLORER_NO_SETUP_WIZARD: '1' };
delete env.WEBVIEW2_USER_DATA_FOLDER;
const launch = () => { const child = spawn(exe, [], { env, stdio: 'ignore' }); child.on('error', () => {}); return child; };
const exited = child => child.exitCode !== null || child.signalCode !== null;
const ps = script => execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim();
/** Visible top-level "tiles-explorer" windows of a process. */
const visible = pid => Number(ps(`Add-Type @'
using System;using System.Text;using System.Runtime.InteropServices;
public static class TrayQa { public delegate bool P(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
 public static int Count(uint pid) { int n = 0; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); var t = new StringBuilder(256); GetWindowText(h, t, 256);
  if (p == pid && IsWindowVisible(h) && t.ToString() == "tiles-explorer") n++; return true; }, IntPtr.Zero); return n; } }
'@
[TrayQa]::Count(${pid})`));
const checks = [];
const check = (ok, label) => { if (!ok) throw Error('FAIL ' + label); checks.push(label); console.log('PASS ' + label); };

const cache = fileURLToPath(new URL('../../.cache/', import.meta.url)); mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'tray-native-'));
const app = launch();
let socket;
try {
  let target;
  for (let i = 0; i < 300 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(x => x.type === 'page' && x.title === 'tiles-explorer'); } catch {}
    if (!target) await pause(100);
  }
  if (!target) throw Error('No WebView target');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { socket.addEventListener('open', ok, { once: true }); socket.addEventListener('error', fail, { once: true }); });
  let id = 0; const pending = new Map();
  socket.addEventListener('message', ({ data }) => { const m = JSON.parse(data), p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); });
  const command = (method, params = {}) => new Promise((ok, fail) => { const n = ++id; pending.set(n, { resolve: ok, reject: fail }); socket.send(JSON.stringify({ id: n, method, params })); });
  const evaluate = async (expression, extra = {}) => { const r = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...extra }); if (r.exceptionDetails) throw Error(r.result?.description ?? r.exceptionDetails.text); return r.result.value; };
  const wait = async (expression, tries = 150) => { for (let i = 0; i < tries; i++) { if (await evaluate(`Boolean(${expression})`)) return; await pause(100); } throw Error(`Timeout: ${expression}`); };
  const until = async (fn, ms, label) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await pause(250); } throw Error('Timeout: ' + label); };
  const center = async sel => evaluate(`(() => { const r = (${sel}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const click = async sel => { const { x, y } = await center(sel); await command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); };
  const enter = async () => { await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); };
  const shot = async name => writeFileSync(join(cache, `tray-${name}.png`), Buffer.from((await command('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

  const pane = (paneId, type, path, col) => ({ id: paneId, type, path, rowStart: 0, colStart: col, rowSpan: 1, colSpan: 1, ...(type === 'cmd' ? { cli: 'cmd' } : {}) });
  const seed = JSON.stringify({ version: 1, tabs: [{ id: 't0', name: 'T', renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes: [pane('p0', 'cmd', folder, 0), pane('p1', 'view', clip, 1)], nextPaneId: 2 } }], activeTabId: 't0', recent: [], nextTabId: 1 });
  await command('Page.enable');
  const loaded = new Promise(ok => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); ok(); } }; socket.addEventListener('message', on); });
  const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});localStorage.removeItem('tiles-explorer:trayOnClose');}` });
  await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  const rows = `document.querySelector('.xterm-rows')`;
  const ticks = async () => Math.max(0, ...[...(await evaluate(`${rows}?.innerText ?? ''`)).matchAll(/tick (\d+)/g)].map(m => Number(m[1])));
  await wait(`${rows}?.textContent.includes('>')`, 300);
  await wait(`document.querySelector('video')`, 300);
  await pause(1500);

  // A terminal that keeps printing (about one line a second), and a playing video.
  await evaluate(`document.querySelector('.xterm').click()`);
  for (const ch of 'for /l %i in (1,1,90) do @(echo tick %i& ping -n 2 127.0.0.1 >nul)') await command('Input.insertText', { text: ch });
  await enter();
  try { await until(async () => (await ticks()) >= 3, 15000, 'ticks start'); } catch (error) {
    await shot('fail');
    throw Error(error.message + ' ' + JSON.stringify(await evaluate(`({ active: document.activeElement?.className, rows: ${rows}?.innerText.slice(-600) })`)));
  }
  await evaluate(`document.querySelector('video').play()`, { userGesture: true });
  await wait(`!document.querySelector('video').paused && document.querySelector('video').currentTime > 0.3`, 100);
  check(visible(app.pid) === 1, 'the window is shown, a terminal is printing and a video is playing');

  // ✕: into the tray, no confirmation, the video stops, the app keeps running.
  await click(`document.querySelector('.win-btn.close')`);
  await until(async () => visible(app.pid) === 0, 5000, 'window hidden');
  check(!exited(app), '✕ hides the window; the app keeps running');
  check(!(await evaluate(`!!document.querySelector('dialog.app-confirm[open]')`)), 'no running-terminal question: nothing is closed');
  check(await evaluate(`document.querySelector('video').paused`), 'the playing video stopped');
  const before = await ticks();
  await pause(hiddenMs);
  check(!exited(app) && visible(app.pid) === 0, `after ${Math.round(hiddenMs / 1000)} s the app still runs hidden`);

  // Launching the app again brings back the same window instead of a second copy.
  const second = launch();
  await until(async () => exited(second), 15000, 'second launch exits');
  check(second.exitCode === 0, 'the second launch hands over and exits');
  await until(async () => visible(app.pid) === 1, 5000, 'window shown again');
  check(true, 'the hidden window is shown again');
  // ✕ was clicked with the mouse; it must not have kept keyboard focus, or the next Enter hides the window again.
  const back = await evaluate(`String(document.activeElement?.className ?? '')`);
  check(back.includes('cm-proxy-input'), `the window comes back with keyboard focus in the terminal, not on ✕ (${back})`);
  await pause(2000);
  const after = await ticks();
  check(after >= before + Math.floor(hiddenMs / 1000 * 0.6), `the terminal kept running while hidden (tick ${before} → ${after})`);
  await shot('restored');
  await until(async () => (await ticks()) >= 90 && (await evaluate(`${rows}.innerText`)).trimEnd().endsWith('>'), Math.max(60000, (90 - after) * 1500), 'loop ends');
  // The caret keeps the typed line (echo alive^-7) apart from the output line (alive-7).
  for (const ch of 'echo alive^-7') await command('Input.insertText', { text: ch });
  // A real Enter, with no click first: it must reach the terminal and leave the window shown.
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', keysScript, '-Action', 'Press', '-AppPid', String(app.pid), '-Keys', 'enter', '-WaitMs', '500'], { encoding: 'utf8' });
  await wait(`${rows}.innerText.split('\\n').some(line => line.trim() === 'alive-7')`, 100);
  check(visible(app.pid) === 1, 'a real Enter after the window came back stays in the terminal and does not hide the window');
  check(true, 'the terminal answers typed input after the window comes back');

  // Setting off: ✕ asks about the running terminal as before; 취소 keeps the window.
  await evaluate(`localStorage.setItem('tiles-explorer:trayOnClose','0')`);
  await click(`document.querySelector('.win-btn.close')`);
  await wait(`document.querySelector('dialog.app-confirm[open]')`, 50);
  check(visible(app.pid) === 1, 'with the setting off ✕ asks first (terminal running) and does not hide');
  await evaluate(`[...document.querySelectorAll('dialog.app-confirm button')].find(b => b.textContent === '취소').click()`);
  await pause(800);
  check(!exited(app) && visible(app.pid) === 1, '취소 keeps the app open');
  await evaluate(`localStorage.removeItem('tiles-explorer:trayOnClose')`);
  console.log(`PASS tray native: ${checks.length} checks`);
} finally {
  socket?.close();
  if (!exited(app)) try { execFileSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { rmSync(folder, { recursive: true, force: true }); } catch {}
}
