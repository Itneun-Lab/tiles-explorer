// Switching to a tab that was hidden (display:none) must show it exactly as it was left: nothing may be
// drawn in a different place or be missing for a frame and then jump into position.
// The check compares what the first frame after the switch would paint with the settled layout.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
const wait = async expression => { for (let i = 0; i < 100; i++) { if (await evaluate(`Boolean(${expression})`)) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw Error(`Timeout: ${expression}`); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// Page errors are printed as they happen: a viewer that throws can take the whole window down.
const pageExceptions = [];
socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  if (message.method === 'Runtime.exceptionThrown') pageExceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
  if (message.method === 'Runtime.exceptionThrown') console.log('PAGE EXCEPTION ' + (message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text).slice(0, 900));
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') console.log('PAGE ERROR ' + message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' ').slice(0, 900));
});
await command('Runtime.enable');

const here = dirname(fileURLToPath(import.meta.url));
const pdf = join(here, '.fixtures', 'pages.pdf');
// Files for the viewers: long enough to scroll, so a lost scroll position or a re-laid-out list shows.
const work = mkdtempSync(join(tmpdir(), 'tiles-tab-switch-'));
const file = (name, text) => { const path = join(work, name); writeFileSync(path, text); return path; };
const lines = (count, make) => Array.from({ length: count }, (_, i) => make(i)).join('\n');
const viewerFiles = {
  json: file('data.json', JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ id: i, name: `항목 ${i}`, tags: ['a', 'b'], nested: { ok: i % 2 === 0 } })), null, 1)),
  text: file('notes.txt', lines(1500, i => `줄 ${i} — the quick brown fox jumps over the lazy dog`)),
  code: file('sample.ts', lines(1200, i => `export const value${i} = ${i}; // line ${i}`)),
  markdown: file('guide.md', lines(300, i => i % 10 === 0 ? `\n## 제목 ${i}\n` : `- 항목 ${i} with some text`)),
  csv: file('table.csv', 'id,name,amount,note\n' + lines(800, i => `${i},이름 ${i},${i * 3},메모 ${i}`)),
  html: file('page.html', `<!doctype html><meta charset="utf-8"><h1>문서</h1>${lines(300, i => `<p>문단 ${i}</p>`)}`),
  docx: join(here, '.fixtures', 'pages.docx'),
  pptx: join(here, '.fixtures', 'pages.pptx'),
  pdf,
  image: join(here, '..', 'src-tauri', 'icons', '128x128@2x.png'),
};
{
  // An archive with many entries, and a small database (skipped when the tools are missing).
  const source = join(work, 'zip-src'); mkdirSync(source);
  for (let i = 0; i < 300; i++) writeFileSync(join(source, `file-${String(i).padStart(3, '0')}.txt`), `content ${i}`);
  const zip = join(work, 'bundle.zip');
  spawnSync('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path '${source}\\*' -DestinationPath '${zip}'`], { windowsHide: true });
  if (existsSync(zip)) viewerFiles.archive = zip;
  const db = join(work, 'data.sqlite');
  spawnSync('python', ['-c', `import sqlite3,sys\nc=sqlite3.connect(sys.argv[1])\nc.execute('create table items(id integer primary key,name text,amount real)')\nc.executemany('insert into items values(?,?,?)',[(i,'name %d'%i,i*1.5) for i in range(600)])\nc.commit()`, db], { windowsHide: true });
  if (existsSync(db)) viewerFiles.sqlite = db;
  const font = String.raw`C:\Windows\Fonts\arial.ttf`;
  if (existsSync(font)) { copyFileSync(font, join(work, 'arial.ttf')); viewerFiles.font = join(work, 'arial.ttf'); }
}
const only = process.env.TAB_SWITCH_KINDS?.split(',');
const viewerKinds = Object.keys(viewerFiles).filter(kind => existsSync(viewerFiles[kind]) && (!only || only.includes(kind)));
const viewerTabs = [];
for (let i = 0; i < viewerKinds.length; i += 2) viewerTabs.push(viewerKinds.slice(i, i + 2));
const cell = (id, type, path, colStart, extra = {}) => ({ id, type, path, rowStart: 0, colStart, rowSpan: 1, colSpan: 1, ...extra });
const tab = (id, name, panes) => ({ id, name, renamed: true, splitChosen: true, layout: { version: 3, split: '1x2', panes, nextPaneId: panes.length } });
const seed = JSON.stringify({ version: 1, activeTabId: 't0', recent: [], nextTabId: 3 + viewerTabs.length, tabs: [
  tab('t0', '탐색기', [cell('p0', 'folder', String.raw`C:\Windows`, 0), cell('p1', 'folder', String.raw`C:\Program Files`, 1)]),
  tab('t1', '다른 탭', [cell('p0', 'folder', String.raw`C:\Users`, 0, { colSpan: 2 })]),
  tab('t2', '도구', [cell('p0', 'cmd', String.raw`C:\Users`, 0, { cli: 'cmd' }), cell('p1', 'view', pdf, 1)]),
  ...viewerTabs.map((kinds, index) => tab(`t${3 + index}`, kinds.join('+'), kinds.map((kind, column) => cell(`p${column}`, 'view', viewerFiles[kind], column, kinds.length === 1 ? { colSpan: 2 } : {})))),
] });

// Everything the page needs: a geometry snapshot of the visible tab and the switch-and-compare routine.
const helpers = `
window.qaSnap = () => {
  const content = document.querySelector('.tab-content[data-active="true"]');
  const out = {};
  if (!content) return out;
  const walk = (el, key) => {
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === 'string' && el.className ? el.className.split(' ')[0] : tag;
    const r = el.getBoundingClientRect();
    const hidden = getComputedStyle(el).visibility === 'hidden';
    out[key] = [cls, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), hidden ? 'hidden' : 'shown'].join(' ');
    if (tag === 'svg' || tag === 'canvas' || cls === 'xterm-rows') return;
    let i = 0;
    for (const child of el.children) walk(child, key + '/' + i++);
  };
  walk(content, '');
  return out;
};
// Scroll everything that scrolls, so a position that is lost or recomputed while hidden shows up.
window.qaScroll = () => {
  const content = document.querySelector('.tab-content[data-active="true"]');
  let count = 0;
  for (const el of content?.querySelectorAll('*') ?? []) {
    if (el.scrollHeight - el.clientHeight < 200 || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
    el.scrollTop = Math.min(360, el.scrollHeight - el.clientHeight); count++;
  }
  return count;
};
window.qaDiff = (frame, settled) => {
  const groups = {};
  for (const key of new Set([...Object.keys(frame), ...Object.keys(settled)])) {
    if (frame[key] === settled[key]) continue;
    const cls = (settled[key] ?? frame[key]).split(' ')[0];
    const group = groups[cls] ??= { count: 0, frame: frame[key] ?? '(absent)', settled: settled[key] ?? '(absent)' };
    group.count++;
  }
  return groups;
};
window.qaSwitch = async (from, to) => {
  const sleep = ms => new Promise(done => setTimeout(done, ms));
  const frameStart = () => Promise.race([new Promise(requestAnimationFrame), sleep(60)]);
  const press = id => document.querySelector('[data-tab-id="' + id + '"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  const active = () => document.querySelector('.tab-item.active')?.dataset.tabId;
  if (active() !== to) { press(to); await sleep(900); }
  const content = document.querySelector('.tab-content[data-active="true"]');
  const before = qaSnap();
  // Created last, so it runs after the app's own observers in the frame that shows the tab again:
  // what it sees is what that frame paints.
  let armed = false, painted = null;
  const observer = new ResizeObserver(() => { if (armed && !painted && active() === to) painted = qaSnap(); });
  observer.observe(content);
  press(from); await sleep(600);
  armed = true; press(to);
  const frames = [];
  for (let i = 0; i < 12 && frames.length < 6; i++) { if (active() === to) frames.push(qaSnap()); await frameStart(); }
  await sleep(900);
  observer.disconnect();
  const settled = qaSnap();
  return {
    elements: Object.keys(settled).length,
    leftAndReturned: qaDiff(before, settled),
    beforeLayout: frames.length ? qaDiff(frames[0], settled) : { missing: { count: 1 } },
    painted: painted ? qaDiff(painted, settled) : { 'no-paint-sample': { count: 1, frame: '', settled: '' } },
    laterFrames: frames.slice(1).map(frame => Object.keys(qaDiff(frame, settled)).length),
  };
};`;

await command('Page.enable');
await command('Emulation.setFocusEmulationEnabled', { enabled: true });
async function load(navigation, viewMode) {
  const loaded = new Promise(resolve => { const on = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { socket.removeEventListener('message', on); resolve(); } }; socket.addEventListener('message', on); });
  const source = `localStorage.setItem('tiles-explorer:app:v1',${JSON.stringify(seed)});localStorage.setItem('tiles-explorer:workspaceRailCollapsed','0');`
    + `localStorage.setItem('tiles-explorer:explorerPreferences',JSON.stringify({...JSON.parse(localStorage.getItem('tiles-explorer:explorerPreferences')||'{}'),navigation:${JSON.stringify(navigation)}}));`
    + `localStorage.setItem('fe.viewPrefs',JSON.stringify({viewMode:${JSON.stringify(viewMode)},treeWidth:240,treeCollapsed:false}));`;
  const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source });
  await command('Page.reload'); await loaded; await command('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  await wait(`document.querySelectorAll('.tab-content[data-active="true"] .fe-root').length === 2`);
  await wait(`[...document.querySelectorAll('.tab-content[data-active="true"] .fe-root')].every(root => root.querySelector('[data-index],[data-idx],.fe-tile-card,.fe-icon-cell'))`);
  await evaluate(helpers);
  await pause(1200);
}
const describe = groups => Object.entries(groups).map(([cls, g]) => `${cls}×${g.count} [${g.frame} → ${g.settled}]`).join('; ') || 'none';
const failures = [];
const report = (label, result) => {
  const painted = Object.keys(result.painted).length, moved = Object.keys(result.leftAndReturned).length;
  console.log(`${painted || moved ? 'FAIL' : 'PASS'} ${label} (${result.elements} elements)`);
  if (painted) console.log(`  first painted frame differs: ${describe(result.painted)}`);
  if (moved) console.log(`  layout differs from before leaving: ${describe(result.leftAndReturned)}`);
  if (Object.keys(result.beforeLayout).length) console.log(`  (before layout of that frame: ${describe(result.beforeLayout)})`);
  if (result.laterFrames.some(Boolean)) console.log(`  (later frames with differences: ${result.laterFrames.join(',')})`);
  if (painted || moved) failures.push(label);
};
// Two runs (a suite has 90 seconds): folder panes by default, the other pane types from tab-switch-viewers.
if (process.env.TAB_SWITCH_SCOPE !== 'viewers') {
  for (const navigation of ['tree', 'compact']) for (const viewMode of ['details', 'list', 'tiles', 'icons']) {
    await load(navigation, viewMode);
    report(`folder panes, ${navigation} / ${viewMode}`, await evaluate(`qaSwitch('t1','t0')`));
    await evaluate(`qaScroll()`); await pause(400);
    report(`folder panes scrolled, ${navigation} / ${viewMode}`, await evaluate(`qaSwitch('t1','t0')`));
  }
} else {
  const show = tabId => evaluate(`document.querySelector('[data-tab-id="${tabId}"]').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}))`);
  await load('compact', 'details');
  // Open every tab once so the viewers load while the others are being checked.
  for (let index = 0; index < viewerTabs.length; index++) { await show(`t${3 + index}`); await pause(700); }
  await show('t2');
  await wait(`document.querySelector('.tab-content[data-active="true"] .xterm-screen') && document.querySelector('.tab-content[data-active="true"] canvas')`);
  await pause(2500);
  report('terminal + PDF viewer', await evaluate(`qaSwitch('t1','t2')`));
  for (let index = 0; index < viewerTabs.length; index++) {
    const tabId = `t${3 + index}`, label = viewerTabs[index].join(' + ');
    await show(tabId); await pause(1200);
    report(`viewers ${label}`, await evaluate(`qaSwitch('t1','${tabId}')`));
    const scrolled = await evaluate(`qaScroll()`); await pause(700);
    report(`viewers ${label}, scrolled (${scrolled} scrollers)`, await evaluate(`qaSwitch('t1','${tabId}')`));
  }
}
rmSync(work, { recursive: true, force: true });
socket.close();
if (failures.length) throw Error(`tab switch is not stable: ${failures.join(' | ')}`);
if (pageExceptions.length) throw Error(`the page threw ${pageExceptions.length} exception(s): ${pageExceptions[0].split('\n')[0]}`);
