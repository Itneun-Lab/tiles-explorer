// A paste the terminal tab's input queue refuses (cmd-lib INPUT_BACKLOG_LIMIT, 16 MB still waiting)
// must say so in the terminal instead of disappearing. Goes through the real paste path
// (proxy textarea → doPaste → term.paste → pty_write), with the clipboard text supplied by the page
// so the OS clipboard is never read or written.
// Run: node scripts/test-explorer-native.mjs --exe <release exe> --no-dev-server --interactive --suite terminal-backlog.native.mjs
// (--interactive shows the window so the screenshot in .cache/terminal-backlog.png has content.)
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const wait = async (expression, tries = 100) => { for (let i = 0; i < tries; i++) { if (await evaluate(`Boolean(${expression})`)) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw Error(`Timeout: ${expression}`); };
const pause = ms => new Promise(r => setTimeout(r, ms));
const check = (ok, label) => { if (!ok) throw Error(label); console.log('PASS ' + label); };

const cache = fileURLToPath(new URL('../../.cache/', import.meta.url)); mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'terminal-backlog-'));
const pane = (id, type, path, col) => ({ id, type, path, rowStart: 0, colStart: col, rowSpan: 1, colSpan: 1 });
const seed = JSON.stringify({ version: 1, tabs: [{ id: 't0', name: 't0', renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes: [pane('p0', 'folder', folder, 0), pane('p1', 'cmd', folder, 1)], nextPaneId: 2 } }], activeTabId: 't0', recent: [], nextTabId: 1 });
await command('Page.enable');
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
const active = `document.querySelector('.tab-content[data-active="true"]')`;
const rows = () => evaluate(`${active}.querySelector('.xterm-rows').innerText`);
await wait(`${active}?.querySelector('.xterm-rows')?.textContent.includes('>')`);
await pause(1500);

// A program that never reads its input, so pasted text stays queued for it.
await evaluate(`${active}.querySelector('.xterm').click()`);
for (const ch of 'powershell -NoProfile -Command Start-Sleep 120') await command('Input.insertText', { text: ch });
await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
await pause(4000);

// Paste through the proxy textarea's paste handler; the page, not the OS clipboard, gives the text.
const paste = async (mb) => {
  await evaluate(`(()=>{const text='a'.repeat(${mb}*1024*1024);const clip=navigator.clipboard;if(clip)clip.readText=async()=>text;else Object.defineProperty(navigator,'clipboard',{configurable:true,value:{readText:async()=>text,writeText:async()=>{}}});${active}.querySelector('.xterm').click();document.activeElement.dispatchEvent(new Event('paste',{bubbles:true,cancelable:true}));return true;})()`);
};
const notice = '[입력 보내지 않음]';
check(!(await rows()).includes(notice), 'no notice before anything is refused');
await paste(12); await pause(3000);
check(!(await rows()).includes(notice), 'a 12 MB paste is queued without a notice');
await paste(8);
await wait(`${active}.querySelector('.xterm-rows').innerText.includes(${JSON.stringify(notice)})`, 150);
const text = await rows();
check(text.includes('프로그램이 앞선 입력을 아직 읽지 않고 있어서') || text.replace(/\s+/g, '').includes('프로그램이앞선입력을아직읽지않고있어서'), 'the next 8 MB paste is refused and the terminal says why');
const shot = join(cache, 'terminal-backlog.png');
const { data } = await command('Page.captureScreenshot', { format: 'png' });
writeFileSync(shot, Buffer.from(data, 'base64'));
console.log('SHOT ' + shot);
console.log('ROWS ' + JSON.stringify(text.split('\n').filter(l => l.trim()).slice(-6)));
socket.close();
