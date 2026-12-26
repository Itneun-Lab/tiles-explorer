if(process.env.NATIVE_QA_INTERACTIVE!=='1')throw Error('This test moves the real mouse. Pass --interactive while the PC is unlocked and idle.');
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, renameSync, readdirSync, statSync } from 'node:fs';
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
// Tauri logs "missing field `cmd`" in the console for each request of the drag bridge (it reads every
// string message as one of its commands); the app's diagnostic log must leave that line out. The console
// is watched through CDP, so the page reloads below don't lose any, and the log is read from where this
// run started writing to it.
const bridgeConsole = [];
socket.addEventListener('message', ({ data }) => { const message = JSON.parse(data); if (message.method !== 'Runtime.consoleAPICalled' || message.params.type !== 'error') return; const text = message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' '); if (text.includes('missing field')) bridgeConsole.push(text); });
await command('Runtime.enable');
const dataDir = readdirSync(process.env.LOCALAPPDATA).find(name => name.endsWith('.tiles-explorer'));
const diagnosticLog = dataDir ? join(process.env.LOCALAPPDATA, dataDir, 'logs', 'diagnostic.log') : null;
const logStart = diagnosticLog && existsSync(diagnosticLog) ? statSync(diagnosticLog).size : 0;
const evaluate = async expression => { const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.result?.description ?? result.exceptionDetails.text); return result.result.value; };
const wait = async expression => { for (let i = 0; i < 100; i++) { if (await evaluate(`Boolean(${expression})`)) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw Error(`Timeout: ${expression}`); };
const first = `document.querySelector('.fe-root')`;
const treeNode = path => `[...${first}.querySelectorAll('.fe-tree-node')].find(node => node.dataset.treePath?.toLowerCase() === ${JSON.stringify(path.toLowerCase())})`;
const input = async (selector, value) => evaluate(`(() => { const el = ${selector}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const key = async (selector, key, extras = {}) => evaluate(`(${selector}).dispatchEvent(new KeyboardEvent('keydown', {key:${JSON.stringify(key)},bubbles:true,cancelable:true,...${JSON.stringify(extras)}})); true`);

import {execFileSync} from 'node:child_process';
const base=fileURLToPath(new URL('../../.cache/',import.meta.url));
const helper=fileURLToPath(new URL('./helpers/windowsDrag.ps1',import.meta.url));
mkdirSync(base,{recursive:true});const root=mkdtempSync(join(base,'os-drag-'));
const source=join(root,'external'),destination=join(root,'app');mkdirSync(source);mkdirSync(destination);
writeFileSync(join(destination,'outbound.txt'),'outbound-content');
for(const name of ['한글 #파일.txt','outbound-move.txt','outbound-cancel.txt'])writeFileSync(join(destination,name),name);
writeFileSync(join(destination,'viewer.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#47a"/></svg>');
for(const name of ['a.txt','b.txt','move.txt'])writeFileSync(join(source,name),name);
const ps=(...args)=>execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',helper,'-AppPid',process.env.NATIVE_QA_APP_PID,'-Folder',source,...args.map(String)],{encoding:'utf8',timeout:20000,stdio:['ignore','pipe','pipe']}).trim();
const layout={version:1,tabs:[{id:'t0',name:'OS drag',renamed:true,splitChosen:true,layout:{version:3,split:'1x2',panes:[{id:'p0',type:'folder',path:destination,rowStart:0,colStart:0,rowSpan:1,colSpan:2}],nextPaneId:1}}],activeTabId:'t0',recent:[],nextTabId:1};
const results=[];let handle;
try{
 await wait(first);await evaluate(`((v)=>{for(const t of ['beforeunload','pagehide'])addEventListener(t,()=>localStorage.setItem('tiles-explorer:app:v1',v));localStorage.setItem('tiles-explorer:app:v1',v)})(${JSON.stringify(JSON.stringify(layout))});localStorage.setItem('fe.viewPrefs',JSON.stringify({viewMode:'details'}));true`);await command('Page.reload');await new Promise(r=>setTimeout(r,500));await wait(`[...document.querySelectorAll('.fe-file-name')].some(el=>el.textContent==='outbound.txt')`);
 const p=JSON.parse(ps('-Action','Arrange'));handle=p.explorerHandle;
 let blocked=false;
 try{ps('-Action','Drag','-Handle',handle,'-SourceHandle',p.appHandle,'-TargetHandle',handle,'-FromX',-9999,'-FromY',-9999,'-ToX',p.dropX,'-ToY',p.dropY);}catch(error){blocked=String(error.stderr).includes('outside the expected test window');if(!blocked)throw error;}
 if(!blocked)throw Error('Unsafe coordinates were not blocked');
 results.push({label:'wrong-window coordinates blocked before input',passed:true});
 console.log('PASS wrong-window coordinates blocked before input');
 const point=selector=>evaluate(`(()=>{const r=(${selector}).getBoundingClientRect();return {x:Math.round(${p.clientX}+(r.left+r.width/2)*devicePixelRatio),y:Math.round(${p.clientY}+(r.top+r.height/2)*devicePixelRatio)}})()`);
 const target=await point(`document.querySelector('.fe-list-scroll')`);
 for(const [files,modifier,moving] of [['a.txt|b.txt','Ctrl',false],['move.txt','Shift',true]]){
  const start=JSON.parse(ps('-Action','Item','-Handle',handle,'-File',files));
  ps('-Action','Drag','-Handle',handle,'-SourceHandle',handle,'-TargetHandle',p.appHandle,'-FromX',start.x,'-FromY',start.y,'-ToX',target.x,'-ToY',target.y,'-Modifier',modifier);
  for(let i=0;i<100&&!files.split('|').every(file=>existsSync(join(destination,file))&&(moving?!existsSync(join(source,file)):existsSync(join(source,file))));i++)await new Promise(r=>setTimeout(r,100));
  const passed=files.split('|').every(file=>existsSync(join(destination,file))&&readFileSync(join(destination,file),'utf8')===file&&(moving?!existsSync(join(source,file)):existsSync(join(source,file))));
  results.push({label:`Explorer -> app ${modifier}`,passed});console.log(passed?'PASS':'FAIL',results.at(-1).label);
 }
 const row=name=>`[...document.querySelectorAll('.fe-list-row')].find(el=>el.querySelector('.fe-file-name')?.textContent===${JSON.stringify(name)})`;
 await evaluate(`window.__nativeOutcomes=[];window.__nativeInput=[];for(const type of ['mousedown','mouseup','dragstart'])document.addEventListener(type,event=>window.__nativeInput.push({type,shift:event.shiftKey,ctrl:event.ctrlKey,row:event.target.closest('.fe-list-row')?.querySelector('.fe-file-name')?.textContent}),true);window.chrome.webview.addEventListener('message',event=>{if(event.data?.type==='tiles-file-drag')window.__nativeOutcomes.push(event.data)});true`);
 async function select(name,modifiers=0){const r=await evaluate(`(()=>{const r=(${row(name)}).getBoundingClientRect();return {x:r.left+35,y:r.top+r.height/2}})()`);await command('Input.dispatchMouseEvent',{type:'mousePressed',...r,button:'left',buttons:1,clickCount:1,modifiers});await command('Input.dispatchMouseEvent',{type:'mouseReleased',...r,button:'left',buttons:0,clickCount:1,modifiers});}
 for(const [names,modifier,cancel] of [[['outbound-move.txt'],'Shift',false],[['outbound-cancel.txt'],'Ctrl',true],[['outbound.txt','한글 #파일.txt'],'Ctrl',false]]){
  await select(names[0]);for(const name of names.slice(1))await select(name,2);
  const outcomes=await evaluate('window.__nativeOutcomes.length');
  const from=await point(row(names[0]));
  ps('-Action','Drag','-Handle',handle,'-SourceHandle',p.appHandle,'-TargetHandle',handle,'-FromX',from.x,'-FromY',from.y,'-ToX',p.dropX,'-ToY',p.dropY,'-Modifier',modifier,...(cancel?['-Cancel']:[]));
  try{await wait(`window.__nativeOutcomes.length>${outcomes}`);}catch(error){results.push({label:'native input trace',events:await evaluate('window.__nativeInput'),outcomes:await evaluate('window.__nativeOutcomes')});throw error;}
  const native=await evaluate('window.__nativeOutcomes.at(-1)');
  if(native.error)throw Error(native.error);
  for(let i=0;i<80&&!cancel&&!names.every(name=>existsSync(join(source,name))&&(modifier==='Shift'?!existsSync(join(destination,name)):true));i++)await new Promise(r=>setTimeout(r,100));
  // A Shell-optimized move may return NONE after moving the files itself.
  // Verify disk contents and source preservation/removal, not MOVE alone.
  const passed=(!cancel||native.effect===0)&&names.every(name=>cancel?!existsSync(join(source,name))&&existsSync(join(destination,name)):existsSync(join(source,name))&&readFileSync(join(source,name),'utf8')===(name==='outbound.txt'?'outbound-content':name)&&(modifier==='Shift'?!existsSync(join(destination,name)):existsSync(join(destination,name))));
  results.push({label:`app -> Explorer ${modifier}${cancel?' cancel':''}`,passed,nativeEffect:native.effect});console.log(passed?'PASS':'FAIL',results.at(-1).label);
 }
 const viewerLayout={...layout,tabs:[{...layout.tabs[0],layout:{version:3,split:'1x2',panes:[{id:'p0',type:'folder',path:destination,rowStart:0,colStart:0,rowSpan:1,colSpan:1},{id:'p1',type:'view',path:'',rowStart:0,colStart:1,rowSpan:1,colSpan:1}],nextPaneId:2}}]};
 await evaluate(`((v)=>{for(const t of ['beforeunload','pagehide'])addEventListener(t,()=>localStorage.setItem('tiles-explorer:app:v1',v));localStorage.setItem('tiles-explorer:app:v1',v)})(${JSON.stringify(JSON.stringify(viewerLayout))});true`);await command('Page.reload');await new Promise(r=>setTimeout(r,500));
 await wait(`document.querySelector('.view-pane')&&[...document.querySelectorAll('.fe-file-name')].some(el=>el.textContent==='viewer.svg')`);
 const image=await point(`[...document.querySelectorAll('.fe-list-row')].find(el=>el.querySelector('.fe-file-name')?.textContent==='viewer.svg')`);
 const view=await point(`document.querySelector('.view-pane')`);
 ps('-Action','Drag','-Handle',handle,'-SourceHandle',p.appHandle,'-TargetHandle',p.appHandle,'-FromX',image.x,'-FromY',image.y,'-ToX',view.x,'-ToY',view.y);
 await wait(`document.querySelector('.pv-single-img')?.naturalWidth===320`);
 results.push({label:'native file -> viewer drop',passed:true});console.log('PASS native file -> viewer drop');
 const logged=diagnosticLog&&existsSync(diagnosticLog)?readFileSync(diagnosticLog).subarray(logStart).toString('utf8').split(/\r?\n/).filter(line=>line.includes('missing field')):null;
 results.push({label:'the diagnostic log leaves out Tauri\'s "missing field cmd" line for the drag bridge',passed:Array.isArray(logged)&&logged.length===0&&bridgeConsole.length>0,log:diagnosticLog,logged,console:bridgeConsole.length});
 console.log(results.at(-1).passed?'PASS':'FAIL',results.at(-1).label,`(log ${logged?.length??'missing'}, console ${bridgeConsole.length})`);
 if(results.some(result=>!result.passed))throw Error('OS drag regression: see '+join(root,'results.json'));
}finally{
 writeFileSync(join(root,'results.json'),JSON.stringify(results,null,2));console.log('Evidence',root);
 if(handle)ps('-Action','Close','-Handle',handle);socket.close();
}
