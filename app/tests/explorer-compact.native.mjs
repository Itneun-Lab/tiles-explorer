// Compact explorer navigation in the real app: the setting swaps the folder tree for up to four location
// buttons (내 PC + favorites, no drives) at the start of the toolbar row, a button jumps to its location, and
// the other favorites stay reachable through the "more" menu. Also the slimmed explorer chrome: no edit
// icons or display panel in the toolbar, terminal / new-window icons in the address row, hidden files as a
// shared setting. CDP only — no desktop mouse or keyboard.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
const evidence = join(fileURLToPath(new URL('../../', import.meta.url)), '.cache', 'explorer-compact');
mkdirSync(evidence, { recursive: true });
const shot = async name => writeFileSync(join(evidence, name + '.png'), Buffer.from((await command('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
const fail = (label, detail) => { throw Error(`${label}: ${JSON.stringify(detail)}`); };
const root = `document.querySelector('.fe-root')`;
const chooseNavigation = async label => {
  await evaluate(`document.querySelector('button[title="설정"]').click();true`);
  await wait(`document.querySelector('.settings-dialog')?.open`);
  await evaluate(`document.querySelector('#settings-tab-general').click();true`);
  await wait(`document.querySelector('#setting-explorer-navigation')`);
  await evaluate(`[...document.querySelector('#setting-explorer-navigation').nextElementSibling.querySelectorAll('button')].find(button => button.textContent === ${JSON.stringify(label)}).click();true`);
};
const closeSettings = async () => {
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await wait(`!document.querySelector('.settings-dialog')`);
};
const state = () => evaluate(`(() => {
  const root = ${root}, bar = root.querySelector('.fe-quickbar'), list = root.querySelector('.fe-list-panel');
  const chips = [...root.querySelectorAll('.fe-quick-chip')];
  const box = element => { const rect = element.getBoundingClientRect(); return { left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom) }; };
  return {
    tree: root.querySelectorAll('.fe-tree-panel, .fe-splitter').length, toggle: Boolean(root.querySelector('button[title="폴더 트리 접기/펼치기"]')),
    bar: bar ? box(bar) : null, list: box(list), rootBox: box(root), path: root.dataset.currentPath,
    chips: chips.map(chip => ({ name: chip.textContent, path: chip.dataset.quickPath, hidden: Boolean(chip.dataset.overflow), current: chip.matches('.fe-selected'), ...box(chip) })),
    more: root.querySelector('.fe-quick-more') ? box(root.querySelector('.fe-quick-more')) : null,
    total: bar ? Number(bar.dataset.quickTotal) : 0, barInToolbar: Boolean(bar && bar.parentElement.matches('.fe-toolbar') && bar.parentElement.firstElementChild === bar),
    toolbar: box(root.querySelector('.fe-toolbar')), filter: box(root.querySelector('.fe-filter-input')),
    removed: [...root.querySelectorAll('.fe-toolbar button')].map(button => button.title).filter(title => ['잘라내기', '복사', '붙여넣기', '삭제', '이름 바꾸기', '탐색기 표시 설정'].includes(title)),
    addressActions: [...root.querySelectorAll('.fe-address-bar .fe-address-actions button')].map(button => ({ label: button.getAttribute('aria-label'), text: button.textContent.trim(), ...box(button) })),
    rows: [...root.querySelectorAll('[data-index],[data-idx]')].map(row => row.textContent).slice(0, 80),
    focusInList: Boolean(document.activeElement?.closest('.fe-file-list')),
    stored: JSON.parse(localStorage.getItem('tiles-explorer:explorerPreferences') || '{}').navigation,
  };
})()`);

try {
  await wait(`${root} && document.querySelector('button[title="설정"]')`);
  await wait(`${root}.querySelector('.fe-tree-panel')`);
  const before = await state();
  if (before.bar || !before.toggle) fail('The tree layout is the default', before);
  // Slim chrome in either layout: one toolbar row without edit icons or the display panel; terminal and
  // new-window are icon-only buttons at the right end of the address row.
  const singleRow = info => info.toolbar.bottom - info.toolbar.top <= (info.filter.bottom - info.filter.top) * 1.7;
  if (before.removed.length || !singleRow(before)) fail('The toolbar is one row without edit icons or the display panel', before);
  if (before.addressActions.length !== 2 || before.addressActions.some(action => action.text || action.right > before.rootBox.right)
    || before.addressActions[0].label !== '이 폴더에서 터미널 패널 열기' || before.addressActions[1].label !== '이 폴더에서 외부 쉘 실행')
    fail('Terminal and new-window are icon buttons in the address row', before.addressActions);
  await shot('1-tree');
  // Their menus open inside the window.
  for (const [label, menuClass] of [['이 폴더에서 터미널 패널 열기', '.cli-shell-menu'], ['이 폴더에서 외부 쉘 실행', '.run-shell-menu:not(.cli-shell-menu)']]) {
    await evaluate(`${root}.querySelector('.fe-address-actions button[aria-label="${label}"]').click();true`);
    await wait(`document.querySelector('${menuClass}')`);
    const menu = await evaluate(`(() => { const rect = document.querySelector('${menuClass}').getBoundingClientRect(); return { left: rect.left, right: rect.right, bottom: rect.bottom, view: [innerWidth, innerHeight], items: document.querySelectorAll('${menuClass} [role=menuitem]').length }; })()`);
    if (!menu.items || menu.left < 0 || menu.right > menu.view[0] || menu.bottom > menu.view[1]) fail(label + ' menu stays inside the window', menu);
    await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await wait(`!document.querySelector('${menuClass}')`);
  }

  // The setting applies at once, while the dialog is still open.
  await chooseNavigation('컴팩트');
  await wait(`${root}.querySelector('.fe-quickbar') && !${root}.querySelector('.fe-tree-panel')`);
  const pressed = await evaluate(`[...document.querySelector('#setting-explorer-navigation').nextElementSibling.querySelectorAll('button')].map(button => button.textContent + ':' + button.getAttribute('aria-pressed')).join(',')`);
  if (pressed !== '트리:false,컴팩트:true') fail('The setting shows the chosen layout', pressed);
  await closeSettings();
  await wait(`${root}.querySelectorAll('.fe-quick-chip').length >= 2`);
  await new Promise(resolve => setTimeout(resolve, 300));
  const compact = await state();
  if (compact.tree || compact.toggle || compact.stored !== 'compact') fail('Compact navigation removes the tree and is saved', compact);
  if (compact.list.left !== compact.rootBox.left || compact.list.right !== compact.rootBox.right || compact.list.right - compact.list.left <= before.list.right - before.list.left)
    fail('The list takes the whole pane width', { before: before.list, after: compact.list, root: compact.rootBox });
  if (compact.chips[0].name !== '내 PC' || compact.chips[0].path !== '') fail('내 PC comes first', compact.chips);
  if (!compact.barInToolbar || !singleRow(compact) || compact.bar.right > compact.rootBox.right) fail('The location buttons open the single toolbar row', compact);
  if (compact.chips.length > 4 || compact.chips.some(chip => /^[a-z]:[\\/]?$/i.test(chip.path))) fail('At most four locations, no drives', compact.chips);
  if ((compact.total > compact.chips.filter(chip => !chip.hidden).length) !== Boolean(compact.more)) fail('The more button is there exactly when locations are left over', compact);
  // In an ordinary two-pane window the whole row (up to four locations) is visible.
  if (compact.rootBox.right - compact.rootBox.left >= 560 && compact.chips.some(chip => chip.hidden)) fail('All row locations fit a normal pane', compact);
  await shot('2-compact');

  // A location button opens its folder and gives the keyboard to the list.
  const favorite = compact.chips.find(chip => chip.path && !chip.hidden);
  await evaluate(`[...${root}.querySelectorAll('.fe-quick-chip')].find(chip => chip.dataset.quickPath === ${JSON.stringify(favorite.path)}).click();true`);
  await wait(`${root}.dataset.currentPath?.toLowerCase() === ${JSON.stringify(favorite.path.toLowerCase())}`);
  await wait(`document.activeElement?.closest('.fe-file-list')`);
  const atFavorite = await state();
  if (!atFavorite.chips.find(chip => chip.path === favorite.path).current) fail('The opened location is marked current', atFavorite.chips);

  // 내 PC lists the drives; a double click goes on from there.
  await evaluate(`${root}.querySelector('.fe-quick-chip').click();true`);
  await wait(`${root}.dataset.currentPath === '' && [...${root}.querySelectorAll('[data-index],[data-idx]')].some(row => /\\([A-Z]:\\)/.test(row.textContent))`);
  await shot('3-this-pc');
  await evaluate(`(() => { const row = [...${root}.querySelectorAll('[data-index],[data-idx]')].find(row => /\\(C:\\)/.test(row.textContent)); row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 })); return true; })()`);
  await wait(`/^c:[\\\\/]?$/i.test(${root}.dataset.currentPath ?? '')`);
  await wait(`[...${root}.querySelectorAll('[data-index],[data-idx]')].some(row => row.textContent.includes('Windows'))`);

  // Hidden files: one switch in the settings dialog for every explorer (C:\ProgramData is a hidden folder).
  const hiddenShown = () => evaluate(`[...document.querySelectorAll('.fe-root')].map(root => { root.querySelector('.fe-list-scroll').scrollTop = 0; return [...root.querySelectorAll('[data-index],[data-idx]')].some(row => row.textContent.includes('ProgramData')); })`);
  const toggleHidden = async () => {
    await evaluate(`document.querySelector('button[title="설정"]').click();true`);
    await wait(`document.querySelector('.settings-dialog')?.open`);
    await evaluate(`document.querySelector('#settings-tab-general').click();true`);
    await wait(`document.querySelector('#setting-file-display')`);
    await evaluate(`[...document.querySelectorAll('.settings-dialog .pref-toggle')].find(button => button.textContent.trim() === '숨김 파일 표시').click();true`);
    await closeSettings();
  };
  const bothAtC = await evaluate(`[...document.querySelectorAll('.fe-root')].map(root => root.dataset.currentPath)`);
  if ((await hiddenShown())[0]) fail('Hidden folders are not listed by default', bothAtC);
  await toggleHidden();
  await wait(`[...${root}.querySelectorAll('[data-index],[data-idx]')].some(row => row.textContent.includes('ProgramData'))`);
  if ((await state()).stored !== 'compact' || JSON.parse(await evaluate(`localStorage.getItem('tiles-explorer:explorerPreferences')`)).showHidden !== true) fail('The hidden-files setting is saved with the shared preferences', await state());
  await shot('3b-hidden-shown');
  await toggleHidden();
  await wait(`![...${root}.querySelectorAll('[data-index],[data-idx]')].some(row => row.textContent.includes('ProgramData'))`);

  // Narrow window: what doesn't fit moves into the menu, nothing is cut off or overlaps.
  await command('Emulation.setDeviceMetricsOverride', { width: 560, height: 700, deviceScaleFactor: 1, mobile: false });
  await new Promise(resolve => setTimeout(resolve, 500));
  const narrow = await state();
  const visible = narrow.chips.filter(chip => !chip.hidden), hidden = narrow.chips.filter(chip => chip.hidden);
  if (narrow.toolbar.right > narrow.rootBox.right + 1 || narrow.addressActions.some(action => action.right > narrow.rootBox.right + 1)) fail('Narrow panes keep the chrome inside', narrow);
  if (narrow.more) {
    if (!narrow.more || visible.some(chip => chip.right > narrow.more.left) || narrow.more.right > narrow.rootBox.right) fail('Hidden locations leave room for the more button', narrow);
    await evaluate(`${root}.querySelector('.fe-quick-more').click();true`);
    await wait(`document.querySelector('.fe-quick-menu')?.matches(':popover-open')`);
    const menu = await evaluate(`(() => { const menu = document.querySelector('.fe-quick-menu'), rect = menu.getBoundingClientRect(); return { items: [...menu.querySelectorAll('[role=menuitem]')].map(item => item.textContent), left: rect.left, right: rect.right, bottom: rect.bottom, view: [innerWidth, innerHeight], background: getComputedStyle(menu).backgroundColor }; })()`);
    if (menu.items.length !== narrow.total - visible.length || menu.items.slice(0, hidden.length).join('|') !== hidden.map(chip => chip.name).join('|') || menu.left < 0 || menu.right > menu.view[0] || menu.bottom > menu.view[1] || /rgba\(0, 0, 0, 0\)|transparent/.test(menu.background))
      fail('The menu lists the hidden locations inside the window', { menu, hidden });
    await shot('4-narrow-menu');
    await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await wait(`!document.querySelector('.fe-quick-menu')`);
  } else if (visible.some(chip => chip.right > narrow.rootBox.right)) fail('Locations fit the narrow pane', narrow);
  else await shot('4-narrow');
  await command('Emulation.clearDeviceMetricsOverride');

  // Back to the tree.
  await chooseNavigation('트리');
  await wait(`${root}.querySelector('.fe-tree-panel') && !${root}.querySelector('.fe-quickbar')`);
  await closeSettings();
  const restored = await state();
  if (!restored.toggle || restored.stored !== 'tree') fail('Switching back restores the tree', restored);
  console.log(JSON.stringify({ passed: true, locations: compact.total, inRow: compact.chips.length, hiddenWhenNarrow: hidden.length, evidence }));
} finally { socket.close(); }
