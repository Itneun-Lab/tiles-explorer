import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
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
const first = `document.querySelector('.fe-root')`;
const treeNode = path => `[...${first}.querySelectorAll('.fe-tree-node')].find(node => node.dataset.treePath?.toLowerCase() === ${JSON.stringify(path.toLowerCase())})`;
const input = async (selector, value) => evaluate(`(() => { const el = ${selector}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const key = async (selector, key, extras = {}) => evaluate(`(${selector}).dispatchEvent(new KeyboardEvent('keydown', {key:${JSON.stringify(key)},bubbles:true,cancelable:true,...${JSON.stringify(extras)}})); true`);

import {copyFileSync,readdirSync} from 'node:fs';
const cache=fileURLToPath(new URL('../../.cache/',import.meta.url));mkdirSync(cache,{recursive:true});const large=mkdtempSync(join(cache,'large-folder-'));const image=fileURLToPath(new URL('./fixtures/explorer-thumbnail.jpg',import.meta.url));
const setupStart=performance.now();for(let i=0;i<20000;i++)writeFileSync(join(large,`file-${String(i).padStart(5,'0')}.txt`),'test');for(let i=0;i<200;i++)copyFileSync(image,join(large,`000-image-${String(i).padStart(3,'0')}.jpg`));
const results={folder:large,items:20200,setupSeconds:(performance.now()-setupStart)/1000,ipc:[],view:[],sort:[],scroll:[]};
const call=(name,args={})=>evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(name)},${JSON.stringify(args)})`);
const frames=()=>evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
try{
 await wait(first);
 for(let i=0;i<3;i++){const start=performance.now();const n=await evaluate(`window.__TAURI_INTERNALS__.invoke('list_directory',{path:${JSON.stringify(large)}}).then(entries=>entries.length)`);if(n!==20200)throw Error('Directory enumeration incomplete');results.ipc.push(+(performance.now()-start).toFixed(1));}
 const layout={version:1,tabs:[{id:'t0',name:'Performance',renamed:true,splitChosen:true,layout:{version:3,split:'1x2',panes:[{id:'p0',type:'folder',path:large,rowStart:0,colStart:0,rowSpan:1,colSpan:2}],nextPaneId:1}}],activeTabId:'t0',recent:[],nextTabId:1};
 await evaluate(`((v)=>{for(const t of ['beforeunload','pagehide'])addEventListener(t,()=>localStorage.setItem('tiles-explorer:app:v1',v));localStorage.setItem('tiles-explorer:app:v1',v)})(${JSON.stringify(JSON.stringify(layout))});localStorage.setItem('fe.viewPrefs',JSON.stringify({viewMode:'details'}));true`);
 const load=performance.now();await command('Page.reload');await new Promise(r=>setTimeout(r,150));await wait(`document.querySelector('.fe-statusbar')?.textContent.includes('20200')||document.querySelector('.fe-statusbar')?.textContent.includes('20,200')`);results.initialLoadMs=+(performance.now()-load).toFixed(1);
 await command('Performance.enable');await command('HeapProfiler.collectGarbage');results.before=(await command('Performance.getMetrics')).metrics.filter(m=>['JSHeapUsedSize','Nodes','Documents','LayoutCount','TaskDuration'].includes(m.name));results.domBefore=await command('Memory.getDOMCounters');
 const root=`[...document.querySelectorAll('.fe-root')].find(el=>el.getBoundingClientRect().width)`;
 for(let i=0;i<6;i++){
  for(const [mode,title] of [['details','자세히 보기'],['list','목록 보기'],['tiles','타일 보기'],['icons','아이콘 보기']]){
   const start=performance.now();await evaluate(`${root}.querySelector('button[title="${title}"]').click();true`);await frames();results.view.push({mode,ms:+(performance.now()-start).toFixed(1)});
   const rows=await evaluate(`${root}.querySelectorAll('.fe-list-row,.fe-list-virtual-row,.fe-tile-card,.fe-icon-cell').length`);if(rows>500)throw Error(`${mode}: virtualization rendered ${rows} nodes`);
   const count=await evaluate(`${root}.querySelector('.fe-statusbar').textContent`);if(!count.includes('20200')&&!count.includes('20,200'))throw Error('View switch lost directory items');
  }
 }
 results.thumbnailCache=await call('thumb_cache_stats');
 await evaluate(`${root}.querySelector('button[title="자세히 보기"]').click();true`);await frames();
 for(const field of ['size','date','name']){const start=performance.now();await evaluate(`${root}.querySelector('.fe-list-header .fe-col-${field}').click();true`);await frames();results.sort.push({field,ms:+(performance.now()-start).toFixed(1)});}
 for(let i=0;i<20;i++){const start=performance.now();await evaluate(`(()=>{const el=${root}.querySelector('.fe-list-scroll');el.scrollTop=${i%2?'0':'el.scrollHeight'};return true})()`);await frames();results.scroll.push(+(performance.now()-start).toFixed(1));}
 results.after=(await command('Performance.getMetrics')).metrics.filter(m=>['JSHeapUsedSize','Nodes','Documents','LayoutCount','TaskDuration'].includes(m.name));results.domAfter=await command('Memory.getDOMCounters');
 await command('HeapProfiler.collectGarbage');results.afterGc=(await command('Performance.getMetrics')).metrics.filter(m=>['JSHeapUsedSize','Nodes','Documents'].includes(m.name));results.domAfterGc=await command('Memory.getDOMCounters');
 results.renderedRows=await evaluate(`${root}.querySelectorAll('.fe-list-row,.fe-list-virtual-row,.fe-tile-card,.fe-icon-cell').length`);
 results.images=await evaluate(`[...document.querySelectorAll('img')].filter(img=>img.complete&&img.naturalWidth>0).length`);
 writeFileSync(join(large,'performance.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));
}finally{socket.close();}
