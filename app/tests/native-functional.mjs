import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';

const port = Number(process.env.NATIVE_CDP_PORT ?? 9230);
const pdfFixture = fileURLToPath(new URL('./.fixtures/pages.pdf', import.meta.url));
const imageFixture = fileURLToPath(new URL('./.fixtures/zoom.svg', import.meta.url));
let target;
for (let attempt = 0; attempt < 100 && !target; attempt++) {
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(item => item.type === 'page' && item.title === 'tiles-explorer'); } catch {}
  if (!target) await new Promise(resolve => setTimeout(resolve, 100));
}
if (!target) throw new Error('Native tiles-explorer WebView target was not found');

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
const command = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, { resolve, reject });
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression => {
  const response = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (response.exceptionDetails) throw new Error(response.result?.description ?? response.exceptionDetails.text);
  return response.result.value;
};
const waitFor = async expression => {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await evaluate(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${expression}`);
};

try {
  if (process.env.NATIVE_QA_ISOLATED !== '1') throw new Error('Set NATIVE_QA_ISOLATED=1 only for an app instance using a disposable WebView2 profile');
  writeFileSync(imageFixture, '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#4a7"/></svg>');
  await waitFor(`Boolean(document.querySelector('.tab-item.active .tab-name')) && Boolean(document.querySelector('.fe-list-row'))`);
  const initialState = await evaluate(`({ tabs: JSON.parse(localStorage.getItem('tiles-explorer:app:v1') || '{}').tabs?.length ?? 1, events: JSON.parse(localStorage.getItem('cl-events') || '[]').length, notes: JSON.parse(localStorage.getItem('nt-notes-v1') || '[]').length })`);
  if (initialState.tabs !== 1 || initialState.events || initialState.notes) throw new Error('Run against a fresh, disposable WebView2 profile');
  if (await evaluate(`document.querySelector('.tab-item.active .tab-name').textContent`) !== 'C:') throw new Error('Initial tab did not use the representative drive name');
  await evaluate(`document.querySelector('.fe-tree-node[data-tree-favorite][data-tree-path$="Documents"]').click(); true`);
  await waitFor(`document.querySelector('.fe-tree-node[data-tree-favorite].fe-selected')?.dataset.treePath?.endsWith('Documents')`);
  await new Promise(resolve => setTimeout(resolve, 300));
  if (!(await evaluate(`document.activeElement?.matches('.fe-tree-node[data-tree-favorite]') && document.activeElement.dataset.treePath.endsWith('Documents')`))) throw new Error('Folder list stole focus after clicking the tree');
  const clickedTreePath = await evaluate(`document.activeElement.dataset.treePath`);
  await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); true`);
  if (!(await evaluate(`document.activeElement?.matches('.fe-tree-node') && document.activeElement.dataset.treePath !== ${JSON.stringify(clickedTreePath)}`))) throw new Error('Tree arrow key did not move focus after navigation');
  await evaluate(`document.querySelector('.fe-nav-btn[title="뒤로"]').click(); true`);
  await waitFor(`!document.querySelector('.fe-tree-node[data-tree-favorite].fe-selected')?.dataset.treePath?.endsWith('Documents')`);
  console.log('PASS tree click retains keyboard focus and subsequent arrow keys stay in the tree');
  await waitFor(`[...document.querySelector('.fe-root').querySelectorAll('.fe-list-row')].some(r => ['ESD', 'Program Files', 'Users'].includes(r.querySelector('.fe-file-name')?.textContent))`);
  const originalPath = await evaluate(`[...document.querySelector('.fe-root').querySelectorAll('.fe-breadcrumb-btn')].at(-1)?.textContent`);
  const folderName = await evaluate(`(() => { const rows = [...document.querySelector('.fe-root').querySelectorAll('.fe-list-row')]; const row = rows.find(r => ['ESD', 'Program Files', 'Users'].includes(r.querySelector('.fe-file-name')?.textContent)); if (!row) throw Error('No known accessible folder is visible'); row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 })); return row.querySelector('.fe-file-name').textContent })()`);
  await waitFor(`[...document.querySelector('.fe-root').querySelectorAll('.fe-breadcrumb-btn')].some(b => b.textContent === ${JSON.stringify(folderName)})`);
  await evaluate(`document.querySelector('.fe-root .fe-nav-btn[title="뒤로"]').click(); true`);
  await waitFor(`![...document.querySelector('.fe-root').querySelectorAll('.fe-breadcrumb-btn')].some(b => b.textContent === ${JSON.stringify(folderName)})`);
  console.log(`PASS folder double-click and back navigation (${originalPath} → ${folderName} → ${originalPath})`);

  await evaluate(`(async()=>{document.querySelector('[aria-label="새로 만들기"]').click();for(let i=0;i<40&&!document.querySelector('.tab-context-menu');i++)await new Promise(r=>setTimeout(r,25));[...document.querySelectorAll('.tab-context-menu .tab-ctx-item')].find(b=>b.textContent.trim()==='새 탭').click();})(); true`);
  await waitFor(`Boolean(document.querySelector('.pre-split-card'))`);
  await evaluate(`document.querySelector('.pre-split-card').click(); true`);
  await waitFor(`document.querySelectorAll('.empty-pill').length === 6`);
  if (await evaluate(`[...document.querySelectorAll('.empty-pill')].some(b => /Calendar|Note|도움말/.test(b.innerText))`)) throw new Error('Retired panels are still offered');
  console.log('PASS panel chooser offers folder, CLI and view only');
  await evaluate(`([...document.querySelectorAll('.empty-pill')].find(b => b.innerText.includes('뷰어'))).click(); true`);
  await waitFor(`Boolean(document.querySelector('.view-pane'))`);
  const dragPayload = JSON.stringify(JSON.stringify([pdfFixture]));
  await evaluate(`(() => { const dt = new DataTransfer(); dt.setData('application/x-tiles-paths', ${dragPayload}); document.querySelector('.view-pane').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return true })()`);
  await waitFor(`Boolean(document.querySelector('.pd-viewer .pd-page-placeholder'))`);
  const pdfStatus = await evaluate(`({ title: document.querySelector('.tab-content:not([style*="none"]) .view-pane .view-filename')?.textContent, page: document.querySelector('.pd-toolbar input')?.value, pages: document.querySelectorAll('.pd-page-placeholder').length })`);
  if (pdfStatus.title !== 'pages.pdf' || pdfStatus.page !== '1' || pdfStatus.pages < 2) throw new Error(`PDF did not open through View pane: ${JSON.stringify(pdfStatus)}`);
  console.log('PASS file drag to View pane and native PDF rendering');
  await evaluate(`(() => { const dt = new DataTransfer(); dt.setData('application/x-tiles-paths', ${JSON.stringify(JSON.stringify([imageFixture]))}); document.querySelector('.view-pane').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return true })()`);
  await waitFor(`Boolean(document.querySelector('.pv-single-img')?.naturalWidth)`);
  await evaluate(`(() => { const c = document.querySelector('.pv-single-canvas'); const r = c.getBoundingClientRect(); c.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientX: r.left + 10, clientY: r.top + 10, bubbles: true, cancelable: true })); return true })()`);
  const zoom = await evaluate(`document.querySelector('.pv-single-img').style.transform`);
  if (!zoom.startsWith('translate(0px, 0px)') || !zoom.includes('scale(1.15)')) throw new Error(`Wheel zoom did not keep the canvas center: ${zoom}`);
  await evaluate(`(() => { const c = document.querySelector('.pv-single-canvas'); c.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true })); return true })()`);
  await evaluate(`document.querySelector('.pv-single-canvas').dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 120, bubbles: true })); true`);
  await evaluate(`document.querySelector('.pv-single-canvas').dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true })); true`);
  if (!(await evaluate(`document.querySelector('.pv-single-img').style.transform.startsWith('translate(40px, 20px)')`))) throw new Error('Photo mouse drag did not pan after zoom');
  console.log('PASS photo wheel zoom is centered and mouse dragging pans the image');
  await evaluate(`(() => {
    const saved = JSON.parse(localStorage.getItem('tiles-explorer:app:v1'));
    const cells = saved.tabs.flatMap(t => t.layout.panes).filter(p => p.type !== 'view');
    cells[0].type = 'calendar'; cells[1].type = 'note';
    localStorage.setItem('cl-events', '[{"title":"preserved event"}]');
    localStorage.setItem('nt-notes-v1', '[{"title":"preserved note"}]');
    localStorage.setItem('nt-master-v1', '{"key":"preserved key"}');
    ((v)=>{for(const t of ['beforeunload','pagehide'])addEventListener(t,()=>localStorage.setItem('tiles-explorer:app:v1',v));localStorage.setItem('tiles-explorer:app:v1',v)})( JSON.stringify(saved));
    location.reload(); return true;
  })()`);
  await waitFor(`Boolean(document.querySelector('.empty-pill')) && Boolean(document.querySelector('.pv-root'))`);
  await new Promise(resolve => setTimeout(resolve, 300));
  const retired = await evaluate(`({ types: JSON.parse(localStorage.getItem('tiles-explorer:app:v1')).tabs.flatMap(t => t.layout.panes).map(p => p.type), events: localStorage.getItem('cl-events'), notes: localStorage.getItem('nt-notes-v1'), key: localStorage.getItem('nt-master-v1') })`);
  if (retired.types.some(type => type === 'calendar' || type === 'note') || retired.events !== '[{"title":"preserved event"}]' || retired.notes !== '[{"title":"preserved note"}]' || retired.key !== '{"key":"preserved key"}') throw new Error(`Retired tools were not restored safely: ${JSON.stringify(retired)}`);
  console.log('PASS retired tool layouts migrate to empty cells without changing note/calendar data');
} finally {
  socket.close();
}
