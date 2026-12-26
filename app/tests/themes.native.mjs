import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
if(process.env.NATIVE_QA_ISOLATED!=='1')throw Error('Use an isolated profile with scripts/test-explorer-native.mjs');
const port=Number(process.env.NATIVE_CDP_PORT);let target;
for(let i=0;i<100&&!target;i++){try{target=(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.type==='page'&&t.title==='tiles-explorer');}catch{}if(!target)await new Promise(resolve=>setTimeout(resolve,100));}
if(!target)throw Error('Isolated app not found');
const socket=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
let id=0;const pending=new Map(),results=[];
socket.onmessage=({data})=>{const m=JSON.parse(data),r=pending.get(m.id);if(r){pending.delete(m.id);m.error?r.reject(Error(m.error.message)):r.resolve(m.result);}};
const command=(method,params={})=>new Promise((resolve,reject)=>{const next=++id;pending.set(next,{resolve,reject});socket.send(JSON.stringify({id:next,method,params}));});
const evaluate=async expression=>{const r=await command('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.result?.description??r.exceptionDetails.text);return r.result.value;};
const wait=async expression=>{for(let i=0;i<100;i++){if(await evaluate(`Boolean(${expression})`))return;await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timeout: '+expression);};
const check=(value,label)=>{if(!value)throw Error(label);results.push(label);console.log('PASS '+label);};
const appearance=async()=>{await evaluate(`document.querySelector('button[title="설정"]').click()`);await wait(`document.querySelector('.settings-dialog')?.open`);await evaluate(`document.querySelector('#settings-tab-appearance').click()`);};
const choose=async id=>{await evaluate(`document.querySelector('.theme-swatch-${id}').closest('button').click()`);await wait(`document.querySelector('.app-shell').dataset.theme===${JSON.stringify(id)}&&document.querySelector('.settings-dialog').dataset.theme===${JSON.stringify(id)}`);};
const capture=async name=>{const r=await command('Page.captureScreenshot',{format:'png'});writeFileSync(fileURLToPath(new URL(`../../.cache/theme-${name}.png`,import.meta.url)),Buffer.from(r.data,'base64'));};
try{
 await wait(`document.querySelector('.fe-root')&&document.querySelector('button[title="설정"]')`);await appearance();
 // Theme set changes over time (v2 added classic/VS Code themes); check invariants, not palettes.
 const ids=await evaluate(`[...document.querySelectorAll('.settings-dialog .theme-card .theme-swatch')].map(el=>[...el.classList].find(c=>c.startsWith('theme-swatch-')).slice(13))`);
 check(ids.length>=4&&new Set(ids).size===ids.length,`settings offers ${ids.length} distinct themes`);
 const seen=new Set();
 for(const id of ids){
  await choose(id);
  const actual=await evaluate(`(()=>{const explorer=document.querySelector('.fe-root'),dialog=document.querySelector('.settings-dialog');const css=getComputedStyle(explorer),d=getComputedStyle(dialog);return {panel:css.getPropertyValue('--panel').trim(),accent:css.getPropertyValue('--accent').trim(),explorer:explorer.dataset.theme,dialog:d.getPropertyValue('--panel').trim(),active:document.querySelector('.settings-dialog .theme-card.active .theme-swatch-'+${JSON.stringify(id)})!==null}})()`);
  check(actual.panel&&actual.accent&&actual.explorer===id&&actual.dialog===actual.panel&&actual.active,`${id}: shell, explorer and settings share the palette (${actual.panel} / ${actual.accent})`);
  seen.add(actual.panel+actual.accent);
  if(['ink','githublight'].includes(id))await capture(id);
 }
 check(seen.size===ids.length,'every theme has its own palette');
 for(const [retired,replacement] of [['porcelain','githublight'],['aurora','ink']]){
  await wait(`localStorage.getItem('tiles-explorer:theme')===document.querySelector('.app-shell').dataset.theme`);
  await evaluate(`localStorage.setItem('tiles-explorer:theme',${JSON.stringify(retired)})`);
  await command('Page.reload');await wait(`document.querySelector('.app-shell')?.dataset.theme===${JSON.stringify(replacement)}`);
  check(true,`${retired} migrates to ${replacement}`);
 }
 await appearance();
 await command('Emulation.setDeviceMetricsOverride',{width:720,height:700,deviceScaleFactor:1,mobile:false});
 check(await evaluate(`(()=>{const d=document.querySelector('.settings-dialog').getBoundingClientRect();return d.left>=0&&d.right<=innerWidth&&d.bottom<=innerHeight})()`),'all theme choices fit the compact settings dialog');
 await choose('ink');await wait(`localStorage.getItem('tiles-explorer:theme')==='ink'`);await command('Page.reload');await wait(`document.querySelector('.app-shell')?.dataset.theme==='ink'`);
 check(await evaluate(`document.querySelector('.fe-root')?.dataset.theme==='ink'`),'saved ink theme is restored after reload');
 writeFileSync(fileURLToPath(new URL('../../.cache/theme-native-results.json',import.meta.url)),JSON.stringify({passed:true,results},null,2));
}finally{socket.close();}
