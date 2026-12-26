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
// Text-like files (.ps1 etc.) open with long lines wrapped: no horizontal scroll by default.
const cache = fileURLToPath(new URL('../../.cache/', import.meta.url)); mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'text-wrap-'));
const file = join(folder, 'long.ps1');
writeFileSync(file, `param([string]$Path)\nWrite-Host "${'아주 긴 줄 '.repeat(20)}" -ForegroundColor Cyan; Get-ChildItem -Path $Path -Recurse | Where-Object { $_.Length -gt 1MB } | Sort-Object Length -Descending | Select-Object -First 20 FullName, Length\n`);
const pane = (id, type, path, col) => ({ id, type, path, rowStart: 0, colStart: col, rowSpan: 1, colSpan: 1 });
const seed = JSON.stringify({ version: 1, tabs: [{ id: 't0', name: 'wrap', renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes: [pane('p0', 'folder', folder, 0), pane('p1', 'view', file, 1)], nextPaneId: 2 } }], activeTabId: 't0', recent: [], nextTabId: 1 });
await command('Page.enable');
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
await wait(`document.querySelector('.view-text-wrap .mk-preview-body pre')`); await new Promise(r => setTimeout(r, 800));
const measure = () => evaluate(`(() => { const s = document.querySelector('.view-text-wrap .mk-preview-scroll'); const pre = s.querySelector('pre'); return { scrollW: s.scrollWidth, clientW: s.clientWidth, preScrollW: pre.scrollWidth, preClientW: pre.clientWidth, wrapClass: !!document.querySelector('.view-text-wrap .mk-reading-wrap'), pressed: document.querySelector('[aria-label="자동 줄바꿈"]')?.getAttribute('aria-pressed') }; })()`);
const on = await measure();
if (process.env.TEXT_SHOT) writeFileSync(process.env.TEXT_SHOT, Buffer.from((await command('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
await evaluate(`document.querySelector('[aria-label="자동 줄바꿈"]').click(); true`); await new Promise(r => setTimeout(r, 300));
const off = await measure();
const remembered = await evaluate(`localStorage.getItem('mk.readingWrap')`);
await evaluate(`document.querySelector('[aria-label="자동 줄바꿈"]').click(); true`);
// The viewer's stylesheet is loaded lazily with the first text file. It must not restyle the rest of the
// app: a bare `* { margin: 0 }` in it used to send the settings <dialog> (centered by margin:auto) to the corner.
await evaluate(`document.querySelector('.title-settings-btn').click(); true`); await wait(`document.querySelector('.settings-dialog[open]')`);
const dialog = await evaluate(`(() => { const r = document.querySelector('.settings-dialog').getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(innerWidth - r.right), top: Math.round(r.top), bottom: Math.round(innerHeight - r.bottom) }; })()`);
await evaluate(`document.querySelector('.settings-dialog .settings-close').click(); true`);
console.log('WRAP', JSON.stringify({ on, off, remembered, dialog }));
socket.close(); try { rmSync(folder, { recursive: true, force: true }); } catch {}
const noScroll = m => m.scrollW <= m.clientW + 1 && m.preScrollW <= m.preClientW + 1;
if (!(on.wrapClass && on.pressed === 'true' && noScroll(on))) throw Error('long lines are not wrapped by default: ' + JSON.stringify(on));
if (!(!off.wrapClass && !noScroll(off) && remembered === '0')) throw Error('turning wrap off did not restore horizontal layout or was not remembered: ' + JSON.stringify(off));
if (Math.abs(dialog.left - dialog.right) > 2 || Math.abs(dialog.top - dialog.bottom) > 2) throw Error('settings dialog is not centered after a text file was opened: ' + JSON.stringify(dialog));
console.log('PASS text files wrap long lines by default; turning it off scrolls horizontally and is remembered');
