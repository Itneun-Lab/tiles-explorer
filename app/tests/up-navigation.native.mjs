// Run against a disposable WebView2 profile with remote debugging enabled.
const port = Number(process.env.NATIVE_CDP_PORT);
const wantedFolder = process.env.TEST_FOLDER ?? 'Users';
if (!Number.isInteger(port) || !port) throw new Error('Set NATIVE_CDP_PORT for the disposable test instance');
// The app opens its debug port a moment after launch; retry like the other native suites.
let target;
for (let i = 0; i < 150 && !target; i++) {
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(item => item.type === 'page' && item.title === 'tiles-explorer'); } catch {}
  if (!target) await new Promise(resolve => setTimeout(resolve, 100));
}
if (!target) throw new Error('tiles-explorer WebView was not found');
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});
let nextId = 0;
const pending = new Map();
socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  const request = pending.get(message.id);
  if (!request) return;
  pending.delete(message.id);
  if (message.error) request.reject(new Error(message.error.message));
  else request.resolve(message.result);
});
const evaluate = expression => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, { resolve: result => {
    if (result.exceptionDetails) reject(new Error(result.result?.description ?? result.exceptionDetails.text));
    else resolve(result.result.value);
  }, reject });
  socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
});
const waitFor = async expression => {
  for (let i = 0; i < 100; i++) {
    if (await evaluate(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${expression}`);
};

try {
  const pane = '.tab-content:not([style*="none"]) .fe-root';
  await waitFor(`Boolean(document.querySelector('${pane} .fe-list-row'))`);
  if (await evaluate(`document.querySelector('${pane}')?.querySelectorAll('.fe-breadcrumb-btn').length === 1`)) {
    await evaluate(`(() => { const row = [...document.querySelectorAll('${pane} .fe-list-row')].find(r => /\(C:\)/.test(r.querySelector('.fe-file-name')?.textContent)); if (!row) throw Error('C: drive is not visible'); row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 })); return true })()`);
    await waitFor(`document.querySelector('${pane}')?.querySelectorAll('.fe-breadcrumb-btn').length > 1`);
  }
  await evaluate(`(() => { const scroller = document.querySelector('${pane} .fe-list-scroll'); scroller.scrollTop = scroller.scrollHeight; return true })()`);
  await waitFor(`[...document.querySelectorAll('${pane} .fe-list-row')].some(r => r.querySelector('.fe-file-name')?.textContent === ${JSON.stringify(wantedFolder)})`);
  const folder = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('${pane} .fe-list-row')];
    const row = rows.find(r => r.querySelector('.fe-file-name')?.textContent === ${JSON.stringify(wantedFolder)});
    if (!row) throw Error('No test folder is visible');
    const name = row.querySelector('.fe-file-name').textContent;
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    return name;
  })()`);
  await waitFor(`[...document.querySelectorAll('${pane} .fe-breadcrumb-btn')].some(b => b.textContent === ${JSON.stringify(folder)})`);
  await evaluate(`(() => {
    const list = document.querySelector('${pane} .fe-file-list');
    list.focus();
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    return true;
  })()`);
  await waitFor(`![...document.querySelectorAll('${pane} .fe-breadcrumb-btn')].some(b => b.textContent === ${JSON.stringify(folder)})`);
  await new Promise(resolve => setTimeout(resolve, 500));
  const result = await evaluate(`(() => {
    const root = document.querySelector('${pane}');
    return {
      selected: [...root.querySelectorAll('.fe-list-row.fe-selected .fe-file-name')].map(e => e.textContent),
      focused: root.querySelector('.fe-file-list') === document.activeElement,
      path: [...root.querySelectorAll('.fe-breadcrumb-btn')].map(e => e.textContent),
      visible: (() => { const row = root.querySelector('.fe-list-row.fe-selected'); const scroller = root.querySelector('.fe-list-scroll'); if (!row || !scroller) return false; const a = row.getBoundingClientRect(); const b = scroller.getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom; })(),
    };
  })()`);
  console.log(JSON.stringify({ folder, ...result }));
  if (!result.selected.includes(folder) || !result.focused || !result.visible) process.exitCode = 1;
  if (process.env.TEST_ROOT_UP === '1') {
    await evaluate(`(() => { const list = document.querySelector('${pane} .fe-file-list'); list.focus(); list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true })); return true })()`);
    await waitFor(`document.querySelector('${pane}')?.querySelectorAll('.fe-breadcrumb-btn').length === 1`);
    await new Promise(resolve => setTimeout(resolve, 300));
    const drive = await evaluate(`(() => { const root = document.querySelector('${pane}'); return { selected: [...root.querySelectorAll('.fe-list-row.fe-selected .fe-file-name')].map(e => e.textContent), focused: root.querySelector('.fe-file-list') === document.activeElement }; })()`);
    console.log(JSON.stringify({ drive }));
    if (!drive.selected.some(name => /\(C:\)|^C:$/.test(name)) || !drive.focused) process.exitCode = 1;
  }
} finally {
  socket.close();
}
