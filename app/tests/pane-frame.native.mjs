// The focused pane is framed the same way whatever it holds: a real click anywhere in a folder pane (a row,
// the empty list, the toolbar, the tree, the status bar) frames it like a terminal or a viewer pane, and the frame
// is one even line all round. That is measured on screenshot pixels, not on computed styles: an inset outline
// once reported "solid 2px" while the explorer's raised address bar and toolbar painted over half of it, so a
// folder pane's frame was 1px at those rows, 2px beside the tree and 3px along the top. Screenshots of a 2x2 tab
// (two folders, a terminal and a text viewer) go to .cache/pane-frame-*.png.
// Run: node scripts/test-explorer-native.mjs --exe <release exe> --no-dev-server --suite pane-frame.native.mjs
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.NATIVE_QA_ISOLATED !== '1') throw Error('Use a disposable WebView2 profile for this functional test');
const port = Number(process.env.NATIVE_CDP_PORT ?? 9258);
let target;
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
const wait = async (expression, tries = 300) => { for (let i = 0; i < tries; i++) { if (await evaluate(`Boolean(${expression})`)) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw Error(`Timeout: ${expression}`); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const cache = fileURLToPath(new URL('../../.cache/', import.meta.url)); mkdirSync(cache, { recursive: true });
const folder = mkdtempSync(join(cache, 'pane-frame-native-'));
for (const name of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(join(folder, name), `${name}\n`.repeat(40));
const pane = (paneId, type, path, row, col) => ({ id: paneId, type, path, rowStart: row, colStart: col, rowSpan: 1, colSpan: 1, ...(type === 'cmd' ? { cli: 'cmd' } : {}) });
const seed = JSON.stringify({ version: 1, tabs: [{ id: 't0', name: 'F', renamed: true, splitChosen: true, layout: { version: 3, split: '2x2', panes: [pane('p0', 'folder', folder, 0, 0), pane('p1', 'cmd', folder, 0, 1), pane('p2', 'folder', folder, 1, 0), pane('p3', 'view', join(folder, 'a.txt'), 1, 1)], nextPaneId: 4 } }], activeTabId: 't0', recent: [], nextTabId: 1 });
await command('Page.enable');
const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source: `if(!sessionStorage.getItem('qa-seeded')){sessionStorage.setItem('qa-seeded','1');localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});}` });
await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });

const cell = n => `document.querySelectorAll('.tab-content[data-active="true"] .pane-cell')[${n}]`;
const checks = [];
const check = (ok, label) => { if (!ok) throw Error('FAIL ' + label); checks.push(label); console.log('PASS ' + label); };
/** The accent color as the pane resolves it (a probe child, so the theme's own variables apply). */
const accentOf = n => `(() => { const p = document.createElement('i'); p.style.color = 'var(--w-accent)'; ${cell(n)}.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })()`;
/** Is the pane framed: focus inside it and its border in the accent color on all four sides. */
const state = n => evaluate(`(() => { const c = ${cell(n)}, s = getComputedStyle(c), accent = ${accentOf(n)}; const sides = [s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftColor]; return { type: c.className, focused: c.matches(':focus-within'), framed: sides.every(x => x === accent), border: s.borderTopWidth + ' ' + sides[0], outline: s.outlineStyle, active: (document.activeElement?.tagName ?? '') + '.' + String(document.activeElement?.className ?? '').slice(0, 40) }; })()`);
const clickAt = async ({ x, y }) => { await command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); await pause(300); };
/** A point inside `selector` of a pane that is not on a button, a field or a row: the given spot of its box. */
const spot = (n, selector, fx, fy) => evaluate(`(() => { const r = ${cell(n)}.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width * ${fx}, y: r.y + r.height * ${fy} }; })()`);
const screenshot = async () => (await command('Page.captureScreenshot', { format: 'png' })).data;
const shoot = async (name, png) => writeFileSync(join(cache, `pane-frame-${name}.png`), Buffer.from(png ?? await screenshot(), 'base64'));
/**
 * How thick the accent frame of pane `n` is on the screenshot: every 4px along each edge (corners left out), the
 * run of accent pixels from the pane's outer edge inward. Returns a histogram per edge, e.g. { left: { 1: 98 } }.
 */
const thickness = (n, png) => evaluate(`(async () => {
  const img = new Image(); img.src = 'data:image/png;base64,${png}'; await img.decode();
  const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
  const g = canvas.getContext('2d'); g.drawImage(img, 0, 0);
  const data = g.getImageData(0, 0, img.width, img.height).data, k = img.width / innerWidth;
  const [ar, ag, ab] = ${accentOf(n)}.match(/\\d+/g).map(Number);
  const accent = (x, y) => { const i = (y * img.width + x) * 4; return Math.abs(data[i] - ar) + Math.abs(data[i + 1] - ag) + Math.abs(data[i + 2] - ab) < 36; };
  // From 2px outside the edge, skip to the first accent pixel (at most 4px in), then count the run.
  const run = (x, y, dx, dy) => { let i = -2; while (i < 4 && !accent(x + dx * i, y + dy * i)) i++; if (i >= 4) return 0; let t = 0; while (t < 12 && accent(x + dx * (i + t), y + dy * (i + t))) t++; return t; };
  const r = ${cell(n)}.getBoundingClientRect();
  const x0 = Math.round(r.left * k), x1 = Math.round(r.right * k) - 1, y0 = Math.round(r.top * k), y1 = Math.round(r.bottom * k) - 1;
  const margin = Math.ceil(10 * k), step = Math.max(1, Math.round(4 * k)), edges = { top: {}, right: {}, bottom: {}, left: {} };
  const add = (edge, t) => { edges[edge][t] = (edges[edge][t] ?? 0) + 1; };
  for (let y = y0 + margin; y <= y1 - margin; y += step) { add('left', run(x0, y, 1, 0)); add('right', run(x1, y, -1, 0)); }
  for (let x = x0 + margin; x <= x1 - margin; x += step) { add('top', run(x, y0, 0, 1)); add('bottom', run(x, y1, 0, -1)); }
  return edges;
})()`);
/** One thickness on every edge: the histogram's only key, or null when the frame is uneven (or missing). */
const even = edges => { const keys = new Set(Object.values(edges).flatMap(h => Object.keys(h))); return keys.size === 1 ? Number([...keys][0]) : null; };
const frameOf = async (n, name) => { const png = await screenshot(); await shoot(name, png); const edges = await thickness(n, png); console.log(`${name} frame:`, JSON.stringify(edges)); return { edges, width: even(edges) }; };

try {
  await wait(`${cell(0)}?.querySelector('[data-index],[data-idx]') && ${cell(1)}?.querySelector('.xterm-rows')?.textContent.includes('>') && ${cell(3)}?.textContent.includes('a.txt')`);
  await pause(1500);
  // A terminal first: the reference look.
  await clickAt(await spot(1, '.xterm', 0.5, 0.5));
  const terminal = await state(1);
  check(terminal.focused && terminal.framed && terminal.outline === 'none', 'a clicked terminal pane is framed by its border: ' + JSON.stringify(terminal));
  const reference = await frameOf(1, 'terminal');
  check(reference.width > 0, 'the terminal frame is one even line: ' + JSON.stringify(reference.edges));
  const places = [
    ['a file row', '[data-index],[data-idx]', 0.5, 0.5],
    ['the empty list below the rows', '.fe-list-scroll', 0.5, 0.9],
    ['the tree', '.fe-tree-panel', 0.5, 0.9],
    ['the status bar', '.fe-statusbar', 0.5, 0.5],
    ['the toolbar gap', '.fe-toolbar', 0.55, 0.5],
  ];
  const misses = [];
  for (const [label, selector, fx, fy] of places) {
    await clickAt(await spot(1, '.xterm', 0.5, 0.5)); // start from the other pane each time
    const at = await spot(2, selector, fx, fy).catch(() => null);
    if (!at) { console.log(`SKIP ${label}: not in this layout`); continue; }
    const hit = await evaluate(`(() => { const e = document.elementFromPoint(${at.x}, ${at.y}); return e ? e.tagName + '.' + String(e.className).slice(0, 40) : null; })()`);
    await clickAt(at);
    const folder = await state(2);
    console.log(`${label} (${hit}):`, JSON.stringify(folder));
    if (!(folder.focused && folder.framed)) misses.push(`${label} → ${folder.active}`);
  }
  check(misses.length === 0, 'a click anywhere in a folder pane frames it like the terminal: ' + JSON.stringify(misses));
  await clickAt(await spot(2, '[data-index],[data-idx]', 0.5, 0.5));
  const clicked = await frameOf(2, 'folder-click');
  check(clicked.width === reference.width, `the folder frame is the terminal's even ${reference.width}px line on every row: ` + JSON.stringify(clicked.edges));
  // Keyboard focus in the list adds the list's own thin frame, kept clear of the pane frame.
  await command('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  await pause(300);
  const list = await evaluate(`(() => { const l = ${cell(2)}.querySelector('.fe-file-list'), s = getComputedStyle(l); return { listVisible: l.matches(':focus-visible'), list: s.outlineStyle + ' ' + s.outlineWidth + ' ' + s.outlineOffset }; })()`);
  console.log('keyboard in the list:', JSON.stringify(list));
  const keyboard = await frameOf(2, 'folder-keyboard');
  check(list.listVisible && keyboard.width === reference.width, 'with the list frame showing, the pane frame stays one even line: ' + JSON.stringify({ list, edges: keyboard.edges }));
  // A viewer pane gets the same line.
  await clickAt(await spot(3, '.view-body', 0.5, 0.5));
  const viewer = await state(3);
  check(viewer.focused && viewer.framed, 'a clicked viewer pane is framed: ' + JSON.stringify(viewer));
  const viewed = await frameOf(3, 'viewer');
  check(viewed.width === reference.width, 'the viewer frame is the same even line: ' + JSON.stringify(viewed.edges));
  console.log(`PASS pane frame native: ${checks.length} checks`);
} finally { socket.close(); try { rmSync(folder, { recursive: true, force: true }); } catch {} }
