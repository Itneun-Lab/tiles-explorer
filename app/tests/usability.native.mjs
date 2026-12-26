// Native checks for the 2026-11-13 usability fixes, on the real app with a disposable profile.
// Run: node scripts/test-explorer-native.mjs --exe <release exe> --no-dev-server --interactive --suite usability.native.mjs
// Real OS keys (browser accelerators, Alt+F4) need --interactive: the window must be focusable.
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

if (process.env.NATIVE_QA_ISOLATED !== '1') throw Error('Use a disposable WebView2 profile for this functional test');
const port = Number(process.env.NATIVE_CDP_PORT ?? 9258);
const appPid = Number(process.env.NATIVE_QA_APP_PID);
const osKeys = process.env.NATIVE_QA_INTERACTIVE === '1';
let target;
for (let i = 0; i < 150 && !target; i++) {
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
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const wait = async (expression, label = expression) => { for (let i = 0; i < 100; i++) { if (await evaluate(`Boolean(${expression})`)) return; await sleep(100); } const state = await evaluate(`JSON.stringify({path:document.querySelector('.fe-root')?.dataset.currentPath,rows:[...document.querySelectorAll('.fe-file-name')].slice(0,8).map(n=>n.textContent),panes:[...document.querySelectorAll('.pane-cell')].map(n=>n.className),alerts:window.__qaAlerts,status:[...document.querySelectorAll('[role=status],[role=alert]')].map(n=>n.textContent)})`).catch(e => String(e)); throw Error(`Timeout: ${label}
${state}`); };
const first = `document.querySelector('.fe-root')`;
const list = `${first}.querySelector('.fe-file-list')`;
const row = name => `[...${first}.querySelectorAll('.fe-list-row')].find(el=>el.querySelector('.fe-file-name')?.textContent===${JSON.stringify(name)})`;
const input = (selector, value) => evaluate(`(() => { const el = ${selector}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const codes = { Enter: 13, Escape: 27, Backspace: 8, F2: 113, C: 67, X: 88, V: 86, N: 78, L: 76, ArrowDown: 40 };
const press = async (key, modifiers = 0) => {
  const code = codes[key] ?? key.toUpperCase().charCodeAt(0), text = key.length === 1 ? (modifiers ? undefined : key) : key === 'Enter' ? '\r' : undefined;
  const k = key.length === 1 ? key.toLowerCase() : key;
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: modifiers & 8 && key.length === 1 ? key.toUpperCase() : k, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, windowsVirtualKeyCode: code, modifiers, ...(text ? { text } : {}) });
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, windowsVirtualKeyCode: code, modifiers });
};
const ALT = 1, CTRL = 2, SHIFT = 8;
const currentPath = () => evaluate(`${first}.dataset.currentPath`);
const pick = name => evaluate(`(()=>{${list}.focus();(${row(name)}).click();return true})()`);
const openPath = async path => {
  await evaluate(`${list}.focus();true`); await press('L', CTRL);
  await wait(`${first}.querySelector('.fe-address-input')`);
  await input(`${first}.querySelector('.fe-address-input')`, path);
  await evaluate(`${first}.querySelector('.fe-address-input').focus();true`); await press('Enter');
};
const alerts = () => evaluate(`window.__qaAlerts.splice(0)`);
const installAlertSpy = () => evaluate(`window.__qaAlerts=[];window.alert=m=>{window.__qaAlerts.push(String(m))};true`);
const ps = (args) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], { encoding: 'utf8', windowsHide: true }).trim();
const keysScript = fileURLToPath(new URL('./helpers/windowsKeys.ps1', import.meta.url));
const osPress = (keys, waitMs = 1200) => JSON.parse(ps(['-File', keysScript, '-Action', 'Press', '-AppPid', String(appPid), '-Keys', keys, '-WaitMs', String(waitMs)]) || '{}');
const appWindows = () => [].concat(JSON.parse(ps(['-File', keysScript, '-Action', 'Windows', '-AppPid', String(appPid)]) || '[]'));
const results = [];
const pass = message => { results.push(message); console.log('PASS ' + message); };

const cache = fileURLToPath(new URL('../../.cache/', import.meta.url));
mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'usability-native-'));
for (const dir of ['Alpha', 'Other\\Deep', 'Dest', 'Doomed']) mkdirSync(join(folder, dir), { recursive: true });
writeFileSync(join(folder, 'note.txt'), 'note');
writeFileSync(join(folder, 'cutme.txt'), 'cut me');
writeFileSync(join(folder, 'IMG_1450.txt'), 'locked');
let locker;

try {
  await wait(first);
  const panes = [{ id: 'p0', type: 'folder', path: folder, rowStart: 0, colStart: 0, rowSpan: 1, colSpan: 1 }, { id: 'p1', type: 'cmd', path: folder, rowStart: 0, colStart: 1, rowSpan: 1, colSpan: 1 }];
  await command('Page.enable');
  const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
  // The app flushes its own state on beforeunload, so seed before the next document's scripts run.
  const seed = JSON.stringify({ version: 1, tabs: [{ id: 't0', name: '탭 1', renamed: false, splitChosen: true, layout: { version: 3, split: '1x2', panes, nextPaneId: 2 } }], activeTabId: 't0', recent: [], nextTabId: 1 });
  const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});}` });
  await command('Page.reload');
  await loaded;
  await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  await wait(`${first} && (${row('Alpha')})`, 'seeded folder pane');
  await wait(`document.querySelector('.pane-cmd .xterm')`, 'terminal pane');
  await installAlertSpy();

  // Drive names appear once ("Windows (C:)", not "Windows (C:) (C:)").
  const doubled = await evaluate(`[...document.querySelectorAll('.fe-tree-node')].map(n=>n.textContent.trim()).filter(t=>/\\(([A-Z]):\\)\\s*\\(\\1:\\)|^[A-Z]: \\([A-Z]:\\)/.test(t))`);
  if (doubled.length) throw Error('Duplicated drive names: ' + doubled.join(', '));
  pass('drive names are not duplicated in the tree');

  // Favorites mirror the folders pinned in Windows Quick Access (same order; files, frequent
  // folders and path-less items such as Recycle Bin excluded).
  const quickAccess = JSON.parse(ps(['-Command', "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ns=(New-Object -ComObject Shell.Application).Namespace('shell:::{679f85cb-0220-4080-b29b-5540cc05aab6}');@($ns.Items() | Where-Object { $_.IsFolder -and $_.IsFileSystem -and $_.ExtendedProperty('System.Home.IsPinned') -eq $true } | ForEach-Object { $_.Path }) | ConvertTo-Json -Compress"]) || '[]');
  if (![].concat(quickAccess).length) console.log('NOTE no folders pinned in Quick Access on this PC');
  const expected = [].concat(quickAccess).map(p => p.toLowerCase());
  await wait(`${first}.querySelector('.fe-tree-node[data-tree-favorite]')`, 'favorites');
  const favorites = (await evaluate(`[...${first}.querySelectorAll('.fe-tree-node[data-tree-favorite]')].map(n=>n.dataset.treePath)`)).map(p => p.toLowerCase());
  if (JSON.stringify(favorites.slice(0, expected.length)) !== JSON.stringify(expected)) throw Error(`Favorites ${JSON.stringify(favorites)} != Quick Access ${JSON.stringify(expected)}`);
  pass(`favorites mirror Windows Quick Access (${expected.length} pinned folders)`);

  // Alt+Enter opens the properties panel and does not open/enter the item.
  await pick('Alpha'); await press('Enter', ALT);
  await wait(`document.querySelector('.fe-props-panel')`, 'properties panel');
  if ((await currentPath()).toLowerCase() !== folder.toLowerCase()) throw Error('Alt+Enter navigated into the folder');
  await evaluate(`document.querySelector('.fe-props-overlay').click();true`);
  pass('Alt+Enter shows properties instead of opening');

  // Ctrl+Shift+C copies the path as text.
  await pick('note.txt'); await press('C', CTRL | SHIFT); await sleep(400);
  const clip = ps(['-Command', 'Get-Clipboard -Raw']);
  if (!clip.toLowerCase().includes(join(folder, 'note.txt').toLowerCase())) throw Error('Ctrl+Shift+C clipboard: ' + clip);
  pass('Ctrl+Shift+C copies the path');

  // Backspace goes Back (history), not Up.
  await evaluate(`(${row('Alpha')}).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));true`);
  await wait(`${first}.dataset.currentPath?.toLowerCase()===${JSON.stringify(join(folder, 'Alpha').toLowerCase())}`, 'enter Alpha');
  await openPath(join(folder, 'Other', 'Deep'));
  await wait(`${first}.dataset.currentPath?.toLowerCase()===${JSON.stringify(join(folder, 'Other', 'Deep').toLowerCase())}`, 'open Deep');
  await evaluate(`${list}.focus();true`); await press('Backspace');
  await wait(`${first}.dataset.currentPath?.toLowerCase()===${JSON.stringify(join(folder, 'Alpha').toLowerCase())}`, 'Backspace returns to Alpha');
  pass('Backspace goes back through history');

  // Address bar: invalid path keeps the text and shows an error; %TEMP% expands.
  await openPath(join(folder, 'missing-folder'));
  await wait(`${first}.querySelector('.fe-address-error')`, 'address error');
  if (await evaluate(`${first}.querySelector('.fe-address-input')?.value`) !== join(folder, 'missing-folder')) throw Error('Invalid address lost the typed text');
  await press('Escape');
  await openPath('%TEMP%');
  for (let i = 0; i < 50 && !/\\temp$/i.test(await currentPath() ?? ''); i++) await sleep(100);
  const temp = await currentPath();
  if (!/\\temp$/i.test(temp)) throw Error('%TEMP% opened ' + temp);
  pass('address bar rejects missing paths and expands %TEMP%');
  await openPath(folder);
  await wait(row('Alpha'));

  // Enter in the address bar hands the keyboard to the list, so an arrow selects there at once: another folder,
  // the folder already shown (it doesn't reload) and 내 PC (opened before any check).
  const selectedRow = `${list}.querySelector('.fe-list-row.fe-selected')?.textContent??null`;
  for (const [target, label] of [[join(folder, 'Other'), 'another folder'], [folder, 'the parent folder'], [folder, 'the folder already shown'], ['내 PC', '내 PC'], [folder, 'the test folder']]) {
    await openPath(target);
    const shown = target === '내 PC' ? '' : target.toLowerCase();
    await wait(`${first}.dataset.currentPath?.toLowerCase()===${JSON.stringify(shown)}&&!${first}.querySelector('.fe-address-input')&&${list}.querySelector('.fe-list-row')`, `open ${label}`);
    await wait(`document.activeElement?.closest('.fe-file-list')&&document.activeElement.closest('.fe-root')===${first}`, `keyboard in the list after Enter on ${label}`);
    const before = await evaluate(selectedRow);
    await press('ArrowDown');
    await wait(`(${selectedRow})!==null&&(${selectedRow})!==${JSON.stringify(before)}`, `arrow selects after Enter on ${label}`);
  }
  pass('Enter in the address bar gives the keyboard to the file list (another folder, the same folder, 내 PC)');

  // New folder: rename box appears for the created folder.
  await evaluate(`${list}.focus();true`); await press('N', CTRL | SHIFT);
  await wait(`${first}.querySelector('.fe-rename-input')`, 'new folder rename input');
  await press('Escape');
  pass('Ctrl+Shift+N starts renaming the new folder');

  // Invalid name: Korean message and the edit box keeps the text.
  await pick('note.txt'); await press('F2');
  await wait(`${first}.querySelector('.fe-rename-input')`);
  await input(`${first}.querySelector('.fe-rename-input')`, 'a:b');
  await evaluate(`${first}.querySelector('.fe-rename-input').focus();true`); await press('Enter'); await sleep(300);
  const invalid = await alerts();
  if (!invalid.some(m => /[가-힣]/.test(m)) || await evaluate(`${first}.querySelector('.fe-rename-input')?.value`) !== 'a:b') throw Error('Invalid name handling: ' + JSON.stringify(invalid));
  await press('Escape');
  if (!existsSync(join(folder, 'note.txt'))) throw Error('Invalid rename touched the file');
  pass('invalid file name shows a Korean message and keeps the input');

  // Rename of a locked file whose name contains "145" must not claim a duplicate name.
  locker = spawn('powershell.exe', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${join(folder, 'IMG_1450.txt')}','Open','ReadWrite','None');Start-Sleep 30;$f.Close()`], { windowsHide: true, stdio: 'ignore' });
  await sleep(1500);
  await pick('IMG_1450.txt'); await press('F2');
  await wait(`${first}.querySelector('.fe-rename-input')`);
  await input(`${first}.querySelector('.fe-rename-input')`, 'IMG_1450-renamed.txt');
  await evaluate(`${first}.querySelector('.fe-rename-input').focus();true`); await press('Enter');
  for (let i = 0; i < 40 && !(await evaluate('window.__qaAlerts.length')); i++) await sleep(100);
  const locked = await alerts();
  if (!locked.length || locked.some(m => m.includes('이미'))) throw Error('Locked rename message: ' + JSON.stringify(locked));
  if (await evaluate(`Boolean(${first}.querySelector('.fe-rename-input'))`)) await press('Escape');
  locker.kill(); locker = null;
  pass('locked-file rename is not misreported as a duplicate: ' + locked[0].split('\n')[0]);

  // Cut + paste, then a second Ctrl+V does nothing (no conflict prompt, no raw error).
  await sleep(500);
  await pick('cutme.txt'); await press('X', CTRL); await sleep(300);
  await evaluate(`(${row('Dest')}).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));true`);
  await wait(`${first}.dataset.currentPath?.toLowerCase().endsWith('\\\\dest')`, 'enter Dest');
  await evaluate(`${list}.focus();true`); await press('V', CTRL);
  for (let i = 0; i < 50 && !existsSync(join(folder, 'Dest', 'cutme.txt')); i++) await sleep(100);
  if (!existsSync(join(folder, 'Dest', 'cutme.txt')) || existsSync(join(folder, 'cutme.txt'))) throw Error('Cut/paste did not move the file');
  await wait(row('cutme.txt'));
  await evaluate(`${list}.focus();true`); await press('V', CTRL); await sleep(1500);
  const second = await alerts();
  if (await evaluate(`Boolean(document.querySelector('.fe-modal-backdrop'))`) || second.length) throw Error('Second paste reacted: ' + JSON.stringify(second));
  pass('second Ctrl+V after a cut-paste does nothing');

  // Cut on D: and paste into a folder on C: moves the file like Windows Explorer (copy, then delete).
  const otherDrive = join(process.env.TEMP, 'tiles-usability-' + Date.now());
  if (otherDrive[0].toLowerCase() !== folder[0].toLowerCase()) {
    mkdirSync(otherDrive);
    try {
      await pick('cutme.txt'); await press('X', CTRL); await sleep(300);
      await openPath(otherDrive);
      await wait(`${first}.dataset.currentPath?.toLowerCase()===${JSON.stringify(otherDrive.toLowerCase())}`, 'open other drive folder');
      await evaluate(`${list}.focus();true`); await press('V', CTRL);
      for (let i = 0; i < 50 && existsSync(join(folder, 'Dest', 'cutme.txt')); i++) await sleep(100);
      const moved = existsSync(join(otherDrive, 'cutme.txt')) && !existsSync(join(folder, 'Dest', 'cutme.txt'));
      const errors = await alerts();
      if (!moved || errors.length) throw Error('Cross-drive cut/paste: ' + JSON.stringify({ moved, errors }));
      pass(`cut on ${folder.slice(0, 2)} + paste on ${otherDrive.slice(0, 2)} moves the file`);
      await openPath(join(folder, 'Dest'));
      await wait(`${first}.dataset.currentPath?.toLowerCase().endsWith('\dest')`, 'back to Dest');
    } finally { rmSync(otherDrive, { recursive: true, force: true }); }
  } else console.log('SKIP cross-drive cut/paste: TEMP is on the same drive');

  // The current folder deleted outside the app: move to the parent with a notice.
  await openPath(join(folder, 'Doomed'));
  await wait(`${first}.dataset.currentPath?.toLowerCase().endsWith('\\\\doomed')`, 'enter Doomed');
  rmSync(join(folder, 'Doomed'), { recursive: true });
  await wait(`${first}.dataset.currentPath?.toLowerCase()===${JSON.stringify(folder.toLowerCase())}`, 'moved to parent after deletion');
  await wait(`[...${first}.querySelectorAll('[role="status"]')].some(n=>n.textContent.includes('상위 폴더'))`, 'deletion notice');
  pass('deleted current folder moves to the parent with a notice');

  if (osKeys) {
    // Browser accelerators are off in release builds; app shortcuts still receive the keys.
    await evaluate(`window.__qaMarker=1;window.__qaKeys=[];addEventListener('keydown',e=>__qaKeys.push((e.ctrlKey?'C':'')+(e.shiftKey?'S':'')+(e.altKey?'A':'')+e.key),true);${list}.focus();true`);
    const before = appWindows().length;
    for (const keys of ['ctrl+shift+p', 'ctrl+p']) {
      const after = osPress(keys, 2000), windows = [].concat(after.windows ?? []);
      if (windows.length > before || !after.foreground) {
        ps(['-File', keysScript, '-Action', 'CloseExtra', '-AppPid', String(appPid)]);
        throw Error(`${keys} opened browser UI (foreground: ${after.foregroundTitle}; windows: ${windows.join(' ; ')})`);
      }
      // Ctrl+P's print preview is drawn inside the WebView; it takes focus away from the page.
      if (!await evaluate(`document.hasFocus()`)) throw Error(`${keys} took focus from the page (print preview?)`);
    }
    osPress('f5', 1500);
    if (await evaluate(`window.__qaMarker`) !== 1) throw Error('F5 reloaded the page');
    const seen = await evaluate(`__qaKeys.join(',')`);
    if (!/CSP|CSp/i.test(seen) || !seen.includes('F5')) throw Error('Keys did not reach the page: ' + seen);
    // Alt+Left still drives the explorer's own Back.
    await evaluate(`${list}.focus();true`);
    const beforeBack = await currentPath();
    await openPath(join(folder, 'Alpha'));
    await wait(`${first}.dataset.currentPath?.toLowerCase().endsWith('\\\\alpha')`);
    await evaluate(`${list}.focus();true`);
    osPress('alt+left', 800);
    await wait(`${first}.dataset.currentPath?.toLowerCase()===${JSON.stringify(beforeBack.toLowerCase())}`, 'Alt+Left back');
    if (await evaluate(`window.__qaMarker`) !== 1) throw Error('Alt+Left navigated the page');
    pass('Ctrl+Shift+P/Ctrl+P open nothing, F5 does not reload, keys still reach the app, Alt+Left = explorer back');

    // Window close with a running terminal asks first; Cancel keeps the app, OK closes it. That is with
    // "트레이로 보내기" off; with it on (the default) Alt+F4 hides the window (tray.native.mjs).
    await evaluate(`localStorage.setItem('tiles-explorer:trayOnClose','0');true`);
    osPress('alt+f4', 800);
    await wait(`document.querySelector('dialog.app-confirm[open]')`, 'close confirmation');
    const message = await evaluate(`document.querySelector('dialog.app-confirm p').textContent`);
    await evaluate(`[...document.querySelectorAll('dialog.app-confirm button')].find(b=>b.textContent==='취소').click();true`);
    await sleep(800);
    process.kill(appPid, 0); // throws if the app exited
    pass('Alt+F4 with a running terminal asks first; Cancel keeps the window: ' + message);
    osPress('alt+f4', 800);
    await wait(`document.querySelector('dialog.app-confirm[open]')`, 'close confirmation (2)');
    command('Runtime.evaluate', { expression: `[...document.querySelectorAll('dialog.app-confirm button')].find(b=>b.textContent==='확인').click()` }).catch(() => {});
    let exited = false;
    for (let i = 0; i < 50 && !exited; i++) { await sleep(100); try { process.kill(appPid, 0); } catch { exited = true; } }
    if (!exited) throw Error('Confirmed close did not exit the app');
    pass('confirming the close exits the app');
  } else console.log('SKIP OS-key checks (run with --interactive)');
} finally {
  locker?.kill();
  try { socket.close(); } catch {}
  // The terminal pane's cwd can hold the folder until the app exits; the runner's next run can clean it.
  try { rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (error) { console.log('cleanup deferred: ' + error.message); }
}
console.log(`PASS usability native: ${results.length} checks`);
