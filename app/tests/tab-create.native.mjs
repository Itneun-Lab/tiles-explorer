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
// + and right-click on empty rail space offer 새 탭 / 새 그룹; the new item opens its name for editing.
const pane = path => ({ id: 'p0', type: 'folder', path, rowStart: 0, colStart: 0, rowSpan: 1, colSpan: 2 });
const seed = JSON.stringify({ version: 1, tabs: [{ id: 't0', name: '문서', renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes: [pane(String.raw`C:\Users`)], nextPaneId: 1 } }], activeTabId: 't0', recent: [], nextTabId: 1 });
await command('Page.enable');
// The test window is hidden and someone may be using the PC: without this the page has no focus, focus
// events don't fire, and the name field is focused but its text is not selected.
await command('Emulation.setFocusEmulationEnabled', { enabled: true });
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});localStorage.setItem('tiles-explorer:workspaceRailCollapsed','0');}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
await wait(`document.querySelector('.tab-item')`); await new Promise(r => setTimeout(r, 1000));
const pause = ms => new Promise(r => setTimeout(r, ms));
const at = async expr => { const p = await evaluate(`(() => { const el = ${expr}; return el ? true : null; })()`); if (!p) { for (const [l, ok] of checks) console.log((ok ? 'PASS ' : 'FAIL ') + l); throw Error('missing: ' + expr); } return evaluate(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`); };
const click = async (p, button = 'left') => { await command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p }); await command('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button, clickCount: 1 }); await command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button, clickCount: 1 }); await pause(300); };
const item = label => `[...document.querySelectorAll('.tab-context-menu .tab-ctx-item')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`;
const typeText = async text => { for (const ch of text) await command('Input.insertText', { text: ch }); };
const enter = async () => { await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await pause(300); };
const checks = [];
// Tab right-click has no "create group" field any more.
await click(await at(`document.querySelector('[data-tab-id="t0"]')`), 'right');
checks.push(['tab menu has no group creation', await evaluate(`!document.querySelector('.tab-context-menu input[aria-label="새 그룹 이름"]')`)]);
await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await pause(200);
// + → 새 그룹: group created, its name field focused with the text selected; type a name.
await click(await at(`document.querySelector('.workspace-add')`));
checks.push(['+ shows 새 탭 / 새 그룹', await evaluate(`Boolean(${item('새 탭')} && ${item('새 그룹')})`)]);
await click(await at(item('새 그룹')));
checks.push(['새 그룹 focuses the selected group name', await evaluate(`(() => { const i = document.activeElement; return i?.classList.contains('tab-group-name-input') && i.value === '새 그룹' && i.selectionStart === 0 && i.selectionEnd === i.value.length; })()`)]);
if (!checks[checks.length - 1][1]) console.log('DETAIL active element after 새 그룹: ' + await evaluate(`(() => { const i = document.activeElement; return JSON.stringify({ tag: i?.tagName, cls: i?.className, value: i?.value, sel: [i?.selectionStart, i?.selectionEnd], inputs: [...document.querySelectorAll('.tab-group-name-input, .tab-name-input')].map(n => n.className + '=' + n.value), groups: [...document.querySelectorAll('.tab-group-label')].map(n => n.textContent), focused: document.hasFocus() }); })()`));
await typeText('프로젝트'); await enter();
checks.push(['typed group name is applied', await evaluate(`[...document.querySelectorAll('.tab-group-label')].some(l => l.textContent === '프로젝트') && document.querySelectorAll('.tab-group .tab-item').length === 1`)]);
// Group right-click → 새 탭: the tab is added inside that group and its name opens for editing.
await click(await at(`document.querySelector('.tab-group-header .tab-group-label')`), 'right');
checks.push(['group menu offers 새 탭 (and not 새 그룹)', await evaluate(`Boolean(${item('새 탭')}) && !${item('새 그룹')}`)]);
await click(await at(item('새 탭')));
checks.push(['새 탭 from the group focuses its name', await evaluate(`document.activeElement?.classList.contains('tab-name-input') === true`)]);
await typeText('회의'); await enter();
checks.push(['the new tab is the last one in that group and active', await evaluate(`(() => { const rows = [...document.querySelectorAll('.tab-group .tab-group-children .tab-item')]; return rows.length === 2 && rows[1].textContent.includes('회의') && rows[1].classList.contains('active') && document.querySelectorAll('.tab-group').length === 1; })()`)]);
// Tab menus have no move or group items, for a tab inside a group and for one outside.
const groupItems = `[...document.querySelectorAll('.tab-context-menu .tab-ctx-item')].filter(b => /에 넣기$|그룹에서 빼기$|로 이동$/.test(b.textContent.trim())).length + [...document.querySelectorAll('.tab-context-menu .tab-ctx-label')].filter(l => l.textContent === '탭 그룹').length`;
await click(await at(`document.querySelector('.tab-group .tab-group-children .tab-item')`), 'right');
checks.push(['grouped tab menu has no move or group items', await evaluate(`Boolean(${item('이름 변경')}) && ${groupItems} === 0`)]);
await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await pause(200);
await click(await at(`document.querySelector('[data-tab-id="t0"]')`), 'right');
checks.push(['ungrouped tab menu has no move or group items', await evaluate(`Boolean(${item('이름 변경')}) && ${groupItems} === 0`)]);
await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await pause(200);
// Right-click on empty rail space → 새 탭: tab created and renamed in place.
await click(await evaluate(`(() => { const r = document.querySelector('.tab-strip').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.bottom - 30 }; })()`), 'right');
checks.push(['empty-space right-click shows the same menu', await evaluate(`Boolean(${item('새 탭')} && ${item('새 그룹')})`)]);
await click(await at(item('새 탭')));
checks.push(['새 탭 focuses its name', await evaluate(`document.activeElement?.classList.contains('tab-name-input') === true`)]);
await typeText('메모'); await enter();
checks.push(['typed tab name is applied and active', await evaluate(`document.querySelector('.tab-item.active')?.textContent.includes('메모') === true`)]);
// Coming back to a tab that was hidden: its folder rows must not be drawn on top of each other for a frame
// (hidden rows used to be measured as 0 high, which moved them all onto the first row).
const select = label => `[...document.querySelectorAll('.tab-item')].find(t => t.textContent.includes(${JSON.stringify(label)})).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`;
const reshown = await evaluate(`(async () => {
  ${select('문서')};
  const frames = [];
  for (let i = 0; i < 6; i++) {
    const content = document.querySelector('.tab-content[data-active="true"]');
    const tops = content?.querySelector('[data-tab-id]') ? [] : [...(content?.querySelectorAll('.fe-list-row') ?? [])].map(row => Math.round(row.getBoundingClientRect().top));
    frames.push(tops.length < 2 ? 'rows' + tops.length : new Set(tops).size === tops.length ? 'ok' : 'stacked');
    await Promise.race([new Promise(requestAnimationFrame), new Promise(done => setTimeout(done, 60))]);
  }
  ${select('메모')};
  await new Promise(done => setTimeout(done, 200));
  return frames.join(',');
})()`);
checks.push([`rows of a tab shown again are never stacked on the first row (${reshown})`, !reshown.includes('stacked') && reshown.includes('ok')]);
checks.push(['the tab created last is active again', await evaluate(`document.querySelector('.tab-item.active')?.textContent.includes('메모') === true`)]);
// Closing a background tab with its × must not switch to it first (the tab selects on mousedown).
const closing = await evaluate(`document.querySelector('[data-tab-id="t0"]').classList.contains('active') ? null : (() => { const r = document.querySelector('[data-tab-id="t0"] .tab-close').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
if (!closing) throw Error('expected t0 to be a background tab at this point');
await command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...closing });
await command('Input.dispatchMouseEvent', { type: 'mousePressed', ...closing, button: 'left', clickCount: 1 });
checks.push(['pressing × on a background tab does not activate it', await evaluate(`document.querySelector('.tab-item.active')?.textContent.includes('메모') === true`)]);
await command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...closing, button: 'left', clickCount: 1 }); await pause(400);
checks.push(['the background tab closes and the active tab stays', await evaluate(`!document.querySelector('[data-tab-id="t0"]') && document.querySelector('.tab-item.active')?.textContent.includes('메모') === true`)]);
for (const [label, ok] of checks) console.log((ok ? 'PASS ' : 'FAIL ') + label);
socket.close();
if (checks.some(([, ok]) => !ok)) throw Error('tab creation checks failed');
