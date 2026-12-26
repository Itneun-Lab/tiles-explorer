import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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
const invoke = (cmd, args = {}) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then(v => ({ ok: true, v }), e => ({ ok: false, e: String(e) }))`);
const checks = [];
const check = (ok, label) => { if (!ok) throw Error('FAIL ' + label); checks.push(label); };
try {
  await wait(`document.querySelector('.fe-tree-node')`);
  const signature = await invoke('device_signature');
  check(signature.ok && /^[0-9a-f]+-\d+$/.test(signature.v), `device signature ${signature.v}`);
  const devices = await invoke('get_portable_devices');
  check(devices.ok && Array.isArray(devices.v), `portable devices listed (${JSON.stringify(devices.v)})`);
  const rows = await evaluate(`document.querySelectorAll('.fe-tree-node[data-tree-device]').length`);
  const roots = await evaluate(`document.querySelectorAll('.fe-root').length`);
  check(rows === devices.v.length * roots, `tree shows ${rows} device rows`);
  // Ids not currently listed are refused: the command can't open arbitrary shell paths.
  const bogus = await invoke('open_portable_device', { id: 'C:\Windows' });
  check(!bogus.ok && bogus.e.includes('연결되어 있지 않습니다'), 'unlisted id is rejected');
  console.log(`PASS portable devices native: ${checks.length} checks\n` + checks.join('\n'));
} finally { socket.close(); }
