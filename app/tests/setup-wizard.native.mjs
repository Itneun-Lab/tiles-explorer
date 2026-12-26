import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// First run of the real app: run with `node scripts/test-explorer-native.mjs --setup-wizard --suite setup-wizard.native.mjs`
// (without --setup-wizard the harness turns the wizard off).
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
const wait = async (expression, tries = 150) => {
  for (let i = 0; i < tries; i++) {
    try { if (await evaluate(`Boolean(${expression})`)) return; } catch (error) { if (!/context|navigat/i.test(String(error))) throw error; } // reload in progress
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(`Timeout: ${expression}`);
};
const key = async (key, code, shift = false) => { const modifiers = shift ? 8 : 0; await command('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, modifiers }); await command('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code, modifiers }); };
const button = label => `[...document.querySelectorAll('.setup-wizard button')].find(b => b.textContent.trim().startsWith(${JSON.stringify(label)}))`;
const press = async label => { await wait(button(label)); await evaluate(`${button(label)}.click();true`); };
const prefs = `JSON.parse(localStorage.getItem('tiles-explorer:explorerPreferences') || '{}')`;
const active = `document.querySelector('.tab-content[data-active="true"]')`;
const state = () => evaluate(`({theme:document.querySelector('.app-shell')?.dataset.theme,horizontal:Boolean(document.querySelector('.app-workspace.tabs-horizontal')),zoom:document.documentElement.style.getPropertyValue('--ui-zoom'),prefs:${prefs},flag:localStorage.getItem('tiles-explorer:setupWizard'),wizard:Boolean(document.querySelector('.setup-wizard')),quickbar:Boolean(${active}?.querySelector('.fe-quickbar'))})`);

try {
  await wait(`document.querySelector('.setup-wizard')?.open`, 300);
  const opened = await evaluate(`(()=>{const d=document.querySelector('.setup-wizard'),r=d.getBoundingClientRect();return {modal:d.matches(':modal'),flag:localStorage.getItem('tiles-explorer:setupWizard'),focus:d.contains(document.activeElement),right:innerWidth-r.right,bottom:innerHeight-r.bottom,width:r.width}})()`);
  if (!opened.modal || opened.flag !== 'pending' || !opened.focus || Math.abs(opened.right - 16) > 2 || Math.abs(opened.bottom - 16) > 2) throw Error('First-run wizard state: ' + JSON.stringify(opened));
  for (let i = 0; i < 10; i++) { await key('Tab', 9, i >= 5); if (!await evaluate(`document.querySelector('.setup-wizard').contains(document.activeElement)`)) throw Error('Tab left the wizard at ' + i); }

  await evaluate(`[...document.querySelectorAll('.setup-wizard .theme-card')].find(b => b.textContent.includes('옥빛')).click();true`);
  await wait(`document.querySelector('.app-shell').dataset.theme === 'light'`);
  await press('다음');
  await press('컴팩트');
  await press('가로');
  await wait(`${active}.querySelector('.fe-quickbar') && document.querySelector('.app-workspace.tabs-horizontal')`);
  const shotDir = fileURLToPath(new URL('../../.cache/', import.meta.url));
  mkdirSync(shotDir, { recursive: true });
  writeFileSync(join(shotDir, 'setup-wizard-native.png'), Buffer.from((await command('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await press('다음');
  await press('간결');
  await press('110%');
  await wait(`document.documentElement.style.getPropertyValue('--ui-zoom') === '1.1'`);
  await press('다음');
  await press('숨김 파일 표시');
  await press('완료');
  await wait(`!document.querySelector('.setup-wizard')`);
  // Theme and workspace saves are debounced; let them land before reloading.
  await wait(`localStorage.getItem('tiles-explorer:theme') === 'light' && localStorage.getItem('tiles-explorer:app:v1')`);
  await new Promise(resolve => setTimeout(resolve, 600));
  const finished = await state();
  if (finished.flag !== 'done' || finished.theme !== 'light' || !finished.horizontal || finished.zoom !== '1.1' || finished.prefs.navigation !== 'compact' || finished.prefs.density !== 'compact' || finished.prefs.showHidden !== true || !finished.quickbar) throw Error('Finished wizard: ' + JSON.stringify(finished));

  await evaluate(`location.reload();true`);
  await new Promise(resolve => setTimeout(resolve, 1500));
  await wait(`document.querySelector('.app-shell') && document.querySelector('.tab-content[data-active="true"] .fe-root')`, 300);
  await new Promise(resolve => setTimeout(resolve, 1500)); // the auto-open check is asynchronous
  const reloaded = await state();
  if (reloaded.wizard || reloaded.flag !== 'done' || reloaded.theme !== 'light' || !reloaded.horizontal || reloaded.zoom !== '1.1' || reloaded.prefs.navigation !== 'compact' || !reloaded.quickbar) throw Error('After reload: ' + JSON.stringify(reloaded));
  console.log('PASS first-run setup wizard: opens modal bottom-right, Tab stays inside, choices apply and persist across reload, not shown again');
} finally { socket.close(); }
