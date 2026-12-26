import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Real key input on the confirmation windows: ←/→ move between 취소 and the other button (wrapping),
// the choice shows a focus ring, and Enter presses the button the arrows chose — the file is kept or
// really deleted. Deletes only files this test creates; meant for the test VM. Run with
// `node scripts/test-explorer-native.mjs --suite confirm-keys.native.mjs`.
// CONFIRM_QA_RING_ONLY=1 only takes the focus-ring pictures (Tab, which older builds have too), so the
// same run on an older build gives the "before" pictures; CONFIRM_QA_SHOT_PREFIX names them.
if (process.env.NATIVE_QA_ISOLATED !== '1') throw Error('Use a disposable WebView2 profile for this functional test');
const ringOnly = process.env.CONFIRM_QA_RING_ONLY === '1';
const prefix = process.env.CONFIRM_QA_SHOT_PREFIX ?? '';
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
const wait = async (expression, tries = 150) => { for (let i = 0; i < tries; i++) { if (await evaluate(`Boolean(${expression})`)) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw Error(`Timeout: ${expression}`); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const cache = fileURLToPath(new URL('../../.cache/', import.meta.url)); mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'confirm-keys-native-'));
const files = ['keep-perm.txt', 'gone-perm.txt', 'keep-trash.txt', 'gone-trash.txt'];
for (const name of files) writeFileSync(join(folder, name), name);
const pane = (paneId, path, col) => ({ id: paneId, type: 'folder', path, rowStart: 0, colStart: col, rowSpan: 1, colSpan: 1 });
const seed = JSON.stringify({ version: 1, tabs: [{ id: 't0', name: 'K', renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes: [pane('p0', folder, 0), pane('p1', 'C:\\', 1)], nextPaneId: 2 } }], activeTabId: 't0', recent: [], nextTabId: 1 });
await command('Page.enable');
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });

const row = name => `[...(document.querySelector('.fe-root')?.querySelectorAll('[data-index],[data-idx]') ?? [])].find(r => r.textContent.includes(${JSON.stringify(name)}))`;
const center = async sel => evaluate(`(() => { const r = (${sel}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
const click = async (sel, button = 'left') => { const { x, y } = await center(sel); await command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 }); await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 }); };
const codes = { Escape: 27, Enter: 13, Tab: 9, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
const SHIFT = 8;
const press = async (key, modifiers = 0) => {
  // A typed Enter (with its character) is what makes the browser press the focused button.
  const typed = key === 'Enter' && !modifiers;
  await command('Input.dispatchKeyEvent', { type: typed ? 'keyDown' : 'rawKeyDown', key, code: key, windowsVirtualKeyCode: codes[key], modifiers, ...(typed ? { text: '\r', unmodifiedText: '\r' } : {}) });
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: codes[key], modifiers });
};
const explorerDialog = `document.querySelector('.fe-confirm')`;
const appDialog = `document.querySelector('dialog.app-confirm[open]')`;
const focused = () => evaluate(`document.activeElement?.closest('.fe-modal-actions, .app-confirm-actions') ? document.activeElement.textContent.trim() : null`);
const ring = () => evaluate(`(() => { const el = document.activeElement, s = getComputedStyle(el); return { visible: el.matches(':focus-visible'), style: s.outlineStyle, width: s.outlineWidth, offset: s.outlineOffset, color: s.outlineColor }; })()`);
const shoot = async (name, sel) => {
  const clip = sel ? await evaluate(`(() => { const r = (${sel}).getBoundingClientRect(); return { x: Math.max(0, r.x - 12), y: Math.max(0, r.y - 12), width: r.width + 24, height: r.height + 24, scale: 1 }; })()`) : undefined;
  writeFileSync(join(cache, `confirm-keys-${prefix}${name}.png`), Buffer.from((await command('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) })).data, 'base64'));
};
const checks = [];
const check = (ok, label) => { if (!ok) throw Error('FAIL ' + label); checks.push(label); console.log('PASS ' + label); };
/** Select a fixture file and open its confirmation with Delete (or Shift+Delete). */
const openDelete = async (name, permanent) => {
  await wait(row(name), 300);
  await click(row(name)); await pause(200);
  await press('Delete', permanent ? SHIFT : 0);
  try { await wait(explorerDialog, 50); } catch {
    const state = await evaluate(`({ active: (document.activeElement?.tagName ?? '') + '.' + (document.activeElement?.className ?? ''), selected: [...document.querySelectorAll('.fe-root .fe-selected')].map(r => r.textContent.trim()) })`);
    await shoot('fail');
    throw Error(`Delete on ${name} opened no confirmation: ${JSON.stringify(state)}`);
  }
  await wait(`document.activeElement?.closest('.fe-modal-actions')`);
};
const arrow = async (key, expected, label) => { await press(key); const now = await focused(); check(now === expected, `${label}: ${key} → ${expected} (got ${now})`); };
const closed = async () => { await wait(`!${explorerDialog}`); };
const gone = async name => { for (let i = 0; i < 50 && existsSync(join(folder, name)); i++) await pause(100); return !existsSync(join(folder, name)); };

try {
  // 0. The focus ring on each kind of button, moved there by Tab (older builds have it too).
  await openDelete('keep-perm.txt', true);
  check(await focused() === '취소', 'Shift+Delete starts on 취소');
  await press('Tab');
  check(await focused() === '영구 삭제', 'Tab moves to 영구 삭제');
  console.log('RING danger ' + JSON.stringify(await ring()));
  await shoot('danger', explorerDialog);
  await press('Tab');
  console.log('RING cancel ' + JSON.stringify(await ring()));
  await shoot('cancel', explorerDialog);
  await press('Escape'); await closed();
  await openDelete('keep-trash.txt', false);
  check(await focused() === '휴지통으로 이동', 'Delete starts on 휴지통으로 이동');
  await press('Tab'); await press('Tab', SHIFT);
  console.log('RING primary ' + JSON.stringify(await ring()));
  await shoot('primary', explorerDialog);
  await press('Escape'); await closed();
  if (ringOnly) console.log(`PASS confirm ring pictures (${prefix || 'no prefix'}): ${checks.length} checks`);
  else await keys();
} finally { socket.close(); try { rmSync(folder, { recursive: true, force: true }); } catch {} }

async function keys() {

  // 1. Shift+Delete: the arrows go round both buttons; Enter on 취소 keeps the file.
  await openDelete('keep-perm.txt', true);
  await arrow('ArrowRight', '영구 삭제', 'permanent');
  const danger = await ring();
  check(danger.visible && danger.style === 'solid' && danger.offset === '2px', 'the arrow-chosen 영구 삭제 shows an outside focus ring: ' + JSON.stringify(danger));
  await shoot('arrow-danger', explorerDialog);
  await arrow('ArrowRight', '취소', 'permanent (wraps)');
  await arrow('ArrowLeft', '영구 삭제', 'permanent (wraps back)');
  await arrow('ArrowLeft', '취소', 'permanent');
  await pause(1000);
  check(await focused() === '취소', 'a second later 취소 still has the focus (no list refresh took it)');
  await press('Enter'); await closed();
  check(existsSync(join(folder, 'keep-perm.txt')), 'Enter on the arrow-chosen 취소 keeps the file');
  check(await evaluate(`!!document.activeElement?.closest('.fe-file-list')`), 'the list has the focus back');

  // 2. Shift+Delete → → → Enter deletes for good.
  await openDelete('gone-perm.txt', true);
  await arrow('ArrowRight', '영구 삭제', 'permanent delete');
  await pause(1000);
  check(await focused() === '영구 삭제', 'a second later 영구 삭제 still has the focus');
  await press('Enter'); await closed();
  check(await gone('gone-perm.txt'), 'Enter on the arrow-chosen 영구 삭제 deletes the file');
  await wait(`!${row('gone-perm.txt')}`);
  check(await evaluate(`!!document.activeElement?.closest('.fe-file-list')`), 'after the delete the list has the focus');
  check(existsSync(join(folder, 'keep-perm.txt')), 'the other file is untouched');

  // 3. Delete: ← to 취소, Enter keeps the file.
  await openDelete('keep-trash.txt', false);
  await arrow('ArrowLeft', '취소', 'recycle');
  const plain = await ring();
  check(plain.visible && plain.style === 'solid', 'the arrow-chosen 취소 shows a focus ring: ' + JSON.stringify(plain));
  await shoot('arrow-cancel', explorerDialog);
  await pause(1000);
  check(await focused() === '취소', 'a second later 취소 still has the focus');
  await press('Enter'); await closed();
  check(existsSync(join(folder, 'keep-trash.txt')), 'Enter on the arrow-chosen 취소 keeps the file (Delete)');

  // 4. Delete: ←, → back to 휴지통으로 이동, Enter moves it to the Recycle Bin.
  await openDelete('gone-trash.txt', false);
  await arrow('ArrowLeft', '취소', 'recycle');
  await arrow('ArrowRight', '휴지통으로 이동', 'recycle');
  const primary = await ring();
  check(primary.visible && primary.style === 'solid' && primary.offset === '2px', 'the accent 휴지통으로 이동 shows an outside focus ring: ' + JSON.stringify(primary));
  await shoot('arrow-primary', explorerDialog);
  await press('Enter'); await closed();
  check(await gone('gone-trash.txt'), 'Enter on the arrow-chosen 휴지통으로 이동 moves the file to the Recycle Bin');
  await wait(`!${row('gone-trash.txt')}`);

  // 5. The app's own 작업 확인 (tab menu → 분할 변경): the same keys, cancel then accept.
  const openSplitConfirm = async () => {
    await click(`document.querySelector('.tab-item.active')`, 'right');
    await wait(`[...document.querySelectorAll('.tab-ctx-split')].find(b => b.textContent.trim() === '2x2')`);
    await click(`[...document.querySelectorAll('.tab-ctx-split')].find(b => b.textContent.trim() === '2x2')`);
    await wait(appDialog);
    await wait(`document.activeElement?.closest('.app-confirm-actions')`);
  };
  await openSplitConfirm();
  check(await focused() === '취소', '작업 확인 starts on 취소');
  await arrow('ArrowRight', '확인', '작업 확인');
  const accept = await ring();
  check(accept.visible && accept.style === 'solid', 'the arrow-chosen 확인 shows a focus ring: ' + JSON.stringify(accept));
  await shoot('app-accept', appDialog);
  await arrow('ArrowRight', '취소', '작업 확인 (wraps)');
  await arrow('ArrowLeft', '확인', '작업 확인 (wraps back)');
  await arrow('ArrowLeft', '취소', '작업 확인');
  await press('Enter');
  await wait(`!${appDialog}`);
  check(await evaluate(`document.querySelectorAll('.fe-root').length`) === 2, 'Enter on the arrow-chosen 취소 keeps both panes');
  await openSplitConfirm();
  await arrow('ArrowRight', '확인', '작업 확인');
  await press('Enter');
  await wait(`!${appDialog}`);
  await wait(`document.querySelectorAll('.fe-root').length === 0`);
  check(true, 'Enter on the arrow-chosen 확인 changes the split (the panes close)');
  console.log(`PASS confirm keys native: ${checks.length} checks`);
}
