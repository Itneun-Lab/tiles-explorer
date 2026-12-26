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


import {createHash,randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {readdirSync,statSync} from 'node:fs';
import {spawn} from 'node:child_process';
const runId=randomUUID();const dRoot=join(fileURLToPath(new URL('../../.cache/',import.meta.url)),'system-transfer-'+runId);const cRoot=join(process.env.NATIVE_QA_SECOND_VOLUME_ROOT??tmpdir(),'tiles-transfer-'+runId);mkdirSync(dRoot,{recursive:true});mkdirSync(cRoot,{recursive:true});
const results=[];const hash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
// Surface the command's error text (a raw rejection only reports "Uncaught (in promise)").
const call=async(name,args)=>{const r=await evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(name)},${JSON.stringify(args)}).then(v=>({ok:true,v}),e=>({ok:false,e:String(e?.message??e)}))`);if(!r.ok)throw Error(`${name} failed: ${r.e}`);return r.v;};
function folder(base,name){const value=join(base,name);mkdirSync(value,{recursive:true});return value;}
async function transfer(label,command,sources,destination,mode='rename',extra={}){const start=performance.now();await call(command,{sources,destination,mode,...extra});const seconds=(performance.now()-start)/1000;results.push({label,passed:true,seconds:+seconds.toFixed(3)});console.log('PASS',label,seconds.toFixed(3)+'s');}
try{
 await wait('window.__TAURI_INTERNALS__');
 for(const [from,to,label] of [[dRoot,cRoot,'D-to-C'],[cRoot,dRoot,'C-to-D']]){
  const source=folder(from,label+'-source'),dest=folder(to,label+'-target');
  const file=join(source,'unicode-한글 file.bin');writeFileSync(file,Buffer.alloc(4*1024*1024,37));const original=hash(file);
  await transfer(label+' copy','copy_items',[file],dest);if(hash(join(dest,'unicode-한글 file.bin'))!==original||!existsSync(file))throw Error(label+' copy corrupted data');
  const move=join(source,'move.bin');writeFileSync(move,Buffer.alloc(2*1024*1024,73));const movedHash=hash(move);
  const nested=folder(source,'Nested');writeFileSync(join(nested,'one.txt'),'one');folder(nested,'Child');writeFileSync(join(nested,'Child','two.txt'),'two');
  // Cross-volume moves copy, publish, then delete the source (like Windows Explorer).
  await transfer(label+' move','move_items',[move],dest);if(existsSync(move)||hash(join(dest,'move.bin'))!==movedHash)throw Error(label+' move corrupted data');
  await transfer(label+' directory move','move_items',[nested],dest);if(existsSync(nested)||readFileSync(join(dest,'Nested','Child','two.txt'),'utf8')!=='two')throw Error(label+' directory move incomplete');
 }
 const conflictSrc=folder(dRoot,'conflicts-source');const sourceFile=join(conflictSrc,'same.txt');writeFileSync(sourceFile,'new-data');
 for(const mode of ['rename','skip','replace']){
  const dest=folder(cRoot,'conflict-'+mode);writeFileSync(join(dest,'same.txt'),'old-data');
  await transfer('conflict '+mode,'copy_items',[sourceFile],dest,mode);
  const contents=readdirSync(dest).filter(name=>statSync(join(dest,name)).isFile()).map(name=>readFileSync(join(dest,name),'utf8'));
  if(mode==='rename'&&!(contents.includes('old-data')&&contents.includes('new-data')))throw Error('rename destroyed an existing destination');
  if(mode==='skip'&&(contents.length!==1||contents[0]!=='old-data'))throw Error('skip overwrote data');
  if(mode==='replace'&&(contents.length!==1||contents[0]!=='new-data'))throw Error('replace failed');
 }
 // An exclusive Windows handle must fail replacement without losing either file.
 const locked=folder(cRoot,'locked');const lockedFile=join(locked,'same.txt');writeFileSync(lockedFile,'locked-original');
 const helper=join(dRoot,'hold-lock.ps1');writeFileSync(helper,`$stream=[IO.File]::Open('${lockedFile.replaceAll("'","''")}',[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);try{Write-Output 'LOCKED';[Console]::Out.Flush();Start-Sleep -Seconds 40}finally{$stream.Dispose()}`);
 const child=spawn('powershell.exe',['-NoProfile','-File',helper],{windowsHide:true,stdio:['ignore','pipe','pipe']});
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Lock helper not ready')),10000);child.stdout.once('data',()=>{clearTimeout(timer);resolve();});child.once('error',reject);});
 let error;try{await call('move_items',{sources:[sourceFile],destination:locked,mode:'replace'});}catch(e){error=String(e);}finally{child.kill();await new Promise(r=>child.exitCode!==null?r():child.once('exit',r));}
 if(!error||readFileSync(lockedFile,'utf8')!=='locked-original'||readFileSync(sourceFile,'utf8')!=='new-data')throw Error('Locked-target failure did not preserve source/destination');results.push({label:'locked target preserves source and destination',passed:true,error});console.log('PASS locked target preserves both files');
 const batch=folder(dRoot,'cancel-source'),cancelDest=folder(cRoot,'cancel-target');const chunk=Buffer.alloc(128*1024,81);for(let i=0;i<1000;i++)writeFileSync(join(batch,String(i).padStart(4,'0')+'.bin'),chunk);
 const progressId='system-'+runId;
 await evaluate(`window.__transferResult=null;window.__transferPromise=window.__TAURI_INTERNALS__.invoke('copy_items',${JSON.stringify({sources:[batch],destination:cancelDest,mode:'rename',progressId})}).then(()=>window.__transferResult='complete',error=>window.__transferResult=String(error));true`);
 await call('cancel_paste',{progressId});await wait('window.__transferResult!==null');const cancelled=await evaluate('window.__transferResult');
 if(!cancelled.includes('Cancelled'))throw Error('Cancellation not observed: '+cancelled);
 if(readdirSync(batch).length!==1000||existsSync(join(cancelDest,'cancel-source')))throw Error('Cancellation published a partial directory or lost source');
 results.push({label:'cancel cross-volume directory copy preserves source and avoids partial publication',passed:true});console.log('PASS cross-volume cancellation rollback');
 const cloudBase=process.env.NATIVE_QA_CLOUD_ROOT;if(cloudBase&&existsSync(cloudBase)){
  const cloud=folder(cloudBase,'tiles-system-qa-'+runId);const small=join(dRoot,'cloud-small.txt');writeFileSync(small,'cloud local mount verification '+runId);
  await transfer('D-to-G cloud mounted path copy','copy_items',[small],cloud);if(hash(small)!==hash(join(cloud,'cloud-small.txt')))throw Error('Cloud local copy mismatch');
  const back=folder(dRoot,'cloud-return');await transfer('G-to-D cloud mounted path move','move_items',[join(cloud,'cloud-small.txt')],back);if(existsSync(join(cloud,'cloud-small.txt'))||hash(small)!==hash(join(back,'cloud-small.txt')))throw Error('Cloud local move mismatch');
  results.push({label:'cloud server synchronization',status:'not verified; mounted filesystem only'});
 }
}finally{writeFileSync(join(dRoot,'results.json'),JSON.stringify({dRoot,cRoot,results},null,2));console.log('Evidence',dRoot);socket.close();}