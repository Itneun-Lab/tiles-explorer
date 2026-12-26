import {fileURLToPath} from 'node:url';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';

if(process.env.NATIVE_QA_ISOLATED!=='1')throw Error('Use scripts/test-explorer-native.mjs with an isolated app profile');
const root=mkdtempSync(fileURLToPath(new URL('../../.cache/html-native-',import.meta.url)));
// The page sits one folder down: a reference that goes up (../shared.svg) leaves its folder and is refused.
const page=join(root,'page');mkdirSync(page);
const file=join(page,'한글 #미리보기.HTML');
writeFileSync(join(root,'shared.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="blue"/></svg>');
writeFileSync(join(page,'local.css'),'.local-style{color:rgb(12,34,56)}');
writeFileSync(join(page,'local.js'),'window.localScript=true;');
writeFileSync(join(page,'photo.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"><rect width="30" height="20" fill="red"/></svg>');
writeFileSync(join(page,'LOGO.SVG'),'<svg xmlns="http://www.w3.org/2000/svg" width="25" height="20"><rect width="25" height="20" fill="green"/></svg>');
// A file of the page's folder that is not a script must not run as one.
writeFileSync(join(page,'notes.txt'),'plain text, not a script');
// 4x4 PNG of rgb(10,200,30): the page may show it but must not read its pixels back.
writeFileSync(join(page,'dot.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGPgOiEHRwzEcQCFAw8B0Y/K4AAAAABJRU5ErkJggg==','base64'));
// H.264 320x180, 3 s: the clip that is committed (scripts/test-browser.mjs copies the same file to .fixtures).
const clip=fileURLToPath(new URL('./fixtures/mixed-video.mp4',import.meta.url));
copyFileSync(clip,join(page,'clip.mp4'));
const content=`<!doctype html><html><head><meta charset="utf-8"><base href="https://invalid.invalid/"><meta http-equiv="refresh" content="0;url=https://invalid.invalid/"><link rel="stylesheet" href="local.css"></head><body><h1 class="local-style">한글 HTML</h1><img src="photo.svg"><img id="up" src="../shared.svg"><script src="local.js"></script><button onclick="this.textContent='동작 확인'">테스트</button><video id="clip" src="clip.mp4" muted preload="auto"></video><img id="dot" src="dot.png"><img id="upper" src="LOGO.SVG"><script>
addEventListener('load',async()=>{
 let isolated=false;try{void parent.document.body}catch{isolated=true}
 let ipc='absent';if(window.__TAURI_INTERNALS__?.invoke){try{ipc=await Promise.race([window.__TAURI_INTERNALS__.invoke('viewer_launch_context').then(()=>'allowed'),new Promise(resolve=>setTimeout(()=>resolve('no-response'),1000))])}catch{ipc='blocked'}}
 const clip=document.querySelector('#clip');
 const video=await new Promise(resolve=>{if(clip.readyState>=2)return resolve(clip.videoWidth);clip.addEventListener('loadeddata',()=>resolve(clip.videoWidth),{once:true});clip.addEventListener('error',()=>resolve('error'),{once:true});setTimeout(()=>resolve('timeout'),5000);});
 // Reading back what was loaded from the disk: canvas pixels of a picture and a video frame, CSS rule text.
 const dot=document.querySelector('#dot');if(!dot.complete)await new Promise(resolve=>{dot.onload=dot.onerror=resolve;});
 const readPixels=source=>{try{const c=document.createElement('canvas');c.width=4;c.height=4;const g=c.getContext('2d');g.drawImage(source,0,0,4,4);g.getImageData(1,1,1,1);return 'readable';}catch(error){return String(error.name);}};
 let rules='missing';const sheet=[...document.styleSheets].find(s=>s.href?.endsWith('local.css'));if(sheet){try{void sheet.cssRules.length;rules='readable';}catch(error){rules=String(error.name);}}
 const read={dot:dot.naturalWidth,picture:readPixels(dot),frame:clip.readyState>=2?readPixels(clip):'no-frame',rules};
 // A script tag on a file that exists but is no script: running it would tell the page the file is there.
 const sniffed=await new Promise(resolve=>{const s=document.createElement('script');s.src='notes.txt';s.onload=()=>resolve('ran');s.onerror=()=>resolve('refused');document.head.append(s);setTimeout(()=>resolve('timeout'),5000);});
 document.querySelector('button').click();
 parent.postMessage({type:'html-native-fixture',isolated,ipc,read,sniffed,upper:document.querySelector('#upper').naturalWidth,localScript:window.localScript===true,css:getComputedStyle(document.querySelector('h1')).color,image:document.querySelector('img').naturalWidth,up:document.querySelector('#up').naturalWidth,video,button:document.querySelector('button').textContent,base:document.baseURI},'*');
});</script></body></html>`;
writeFileSync(file,content);
const port=Number(process.env.NATIVE_CDP_PORT);let target;
for(let i=0;i<100&&!target;i++){
 try{target=(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.type==='page'&&t.title==='tiles-explorer');}catch{}
 if(!target)await new Promise(resolve=>setTimeout(resolve,100));
}
if(!target)throw Error('Isolated native app not found');
const socket=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
const pending=new Map();let id=0;const checks=[];
socket.onmessage=({data})=>{const m=JSON.parse(data),r=pending.get(m.id);if(r){pending.delete(m.id);m.error?r.reject(Error(m.error.message)):r.resolve(m.result);}};
const command=(method,params={})=>new Promise((resolve,reject)=>{const next=++id;pending.set(next,{resolve,reject});socket.send(JSON.stringify({id:next,method,params}));});
const evaluate=async expression=>{const r=await command('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.result?.description??r.exceptionDetails.text);return r.result.value;};
const wait=async expression=>{for(let i=0;i<100;i++){if(await evaluate(`Boolean(${expression})`))return;await new Promise(resolve=>setTimeout(resolve,100));}throw Error(`Timeout: ${expression}`);};
const check=(ok,label)=>{if(!ok)throw Error(label);checks.push(label);console.log('PASS '+label);};
const drop=path=>evaluate(`(()=>{const dt=new DataTransfer();dt.setData('application/x-tiles-paths',${JSON.stringify(JSON.stringify([path]))});document.querySelector('.view-pane').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`);
try{
 await wait(`document.querySelector('[aria-label="새로 만들기"]')`);
 await evaluate(`(async()=>{document.querySelector('[aria-label="새로 만들기"]').click();for(let i=0;i<40&&!document.querySelector('.tab-context-menu');i++)await new Promise(r=>setTimeout(r,25));[...document.querySelectorAll('.tab-context-menu .tab-ctx-item')].find(b=>b.textContent.trim()==='새 탭').click();})()`);await wait(`document.querySelector('.pre-split-card')`);
 await evaluate(`document.querySelector('.pre-split-card').click()`);await wait(`[...document.querySelectorAll('.empty-pill')].some(b=>b.innerText.includes('뷰어'))`);
 await evaluate(`([...document.querySelectorAll('.empty-pill')].find(b=>b.innerText.includes('뷰어'))).click()`);await wait(`document.querySelector('.view-pane')`);
 await evaluate(`window.__htmlQA=[];addEventListener('message',e=>{if(e.source===document.querySelector('.html-viewer-frame')?.contentWindow&&e.data?.type==='html-native-fixture')__htmlQA.push({data:e.data,origin:e.origin});})`);
 await drop(file);await wait(`window.__htmlQA.length>0`);
 const result=await evaluate('window.__htmlQA[0]');
 check(result.origin==='null'&&result.data.isolated,'sandbox prevents access to parent app DOM');
 check(result.data.ipc!=='allowed','HTML cannot invoke the app native IPC command');
 check(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\//.test(result.data.base),'the page files come from the app loopback file server');
 check(result.data.localScript&&result.data.css==='rgb(12, 34, 56)'&&result.data.image===30,'relative JS, CSS and image load from the page folder');
 check(result.data.up===0,'a picture one folder up (../) is outside the page folder and does not load');
 await wait(`document.querySelector('.html-viewer-notice[data-blocked="files"]')?.textContent.includes('../shared.svg')`);
 check(true,'the viewer says which file outside the folder it kept out (../shared.svg)');
 check(result.data.video===320,'a relative video loads its first frame');
 check(result.data.read.dot===4&&result.data.read.picture==='SecurityError'&&result.data.read.frame==='SecurityError','the page cannot read back the pixels of a picture or video it loaded');
 check(result.data.read.rules==='SecurityError','the page cannot read the rules of a CSS file it loaded');
 check(result.data.sniffed==='refused','a file that is no script does not run as one, so the page cannot probe the disk with script tags');
 check(result.data.upper===25,'a picture named in upper case (.SVG) shows');
 check(result.data.button==='동작 확인','HTML inline interaction works');
 check(result.data.base.includes(encodeURIComponent('한글'))===false&&result.data.base.includes('html-native-'),'local resource base ignores document base/refresh and retains its fixture folder');
 await evaluate(`[...document.querySelectorAll('.html-viewer-toolbar button')].find(b=>b.textContent==='소스').click()`);await wait(`document.querySelector('.html-viewer-source')`);
 check(await evaluate(`document.querySelector('.html-viewer-source').textContent===${JSON.stringify(content)}&&!document.querySelector('.html-viewer-frame')`),'source view shows original text without executing it');
 await evaluate(`[...document.querySelectorAll('.html-viewer-toolbar button')].find(b=>b.textContent==='미리보기').click()`);await wait(`window.__htmlQA.length>1`);
 writeFileSync(file,content.replace('한글 HTML','새로고침 확인'));
 await evaluate(`[...document.querySelectorAll('.html-viewer-toolbar button')].find(b=>b.textContent==='새로고침').click()`);await wait(`window.__htmlQA.length>2`);
 await evaluate(`[...document.querySelectorAll('.html-viewer-toolbar button')].find(b=>b.textContent==='소스').click()`);await wait(`document.querySelector('.html-viewer-source')?.textContent.includes('새로고침 확인')`);
 check(true,'refresh rereads the changed file');
 const themeFile=join(root,'theme.htm');
 writeFileSync(themeFile,readFileSync(fileURLToPath(new URL('../../docs/design/theme-proposals.html',import.meta.url)),'utf8')+`<script>addEventListener('load',()=>{document.querySelector('[data-theme="hanji"]').click();parent.postMessage({type:'html-native-fixture',theme:document.querySelector('#primary .preview-label strong').textContent,cards:document.querySelectorAll('.theme-card').length},'*')})</script>`);
 await drop(themeFile);await wait(`window.__htmlQA.some(x=>x.data.theme==='한지')`);
 check(await evaluate(`window.__htmlQA.find(x=>x.data.theme==='한지').data.cards===12`),'real theme proposal renders twelve cards and switches to Hanji in the native viewer');
 // Two HTML viewers side by side: the second opens while the first one's sandboxed frame is alive
 // (with asset:// that was when its files failed most), and refreshing one reloads its files.
 const pairPage=name=>{const dir=join(root,name);mkdirSync(dir);writeFileSync(join(dir,'pair.css'),'h1{color:rgb(1,2,3)}');copyFileSync(join(root,'shared.svg'),join(dir,'shared.svg'));writeFileSync(join(dir,'pair.js'),`window.pairScript=${JSON.stringify(name)};`);
  const file=join(dir,name+'.html');writeFileSync(file,`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="pair.css"></head><body><h1>${name}</h1><img src="shared.svg"><script src="pair.js"></script><script>addEventListener('load',()=>parent.postMessage({type:'html-native-pair',name:${JSON.stringify(name)},ok:window.pairScript===${JSON.stringify(name)}&&getComputedStyle(document.querySelector('h1')).color==='rgb(1, 2, 3)'&&document.querySelector('img').naturalWidth===40},'*'))</script></body></html>`);return file;};
 const left=pairPage('left'),right=pairPage('right');
 const active=`document.querySelector('.tab-content[data-active="true"]')`;
 await evaluate(`window.__pairQA=[];addEventListener('message',e=>{if(e.data?.type==='html-native-pair'&&[...document.querySelectorAll('.html-viewer-frame')].some(f=>f.contentWindow===e.source))__pairQA.push(e.data);})`);
 await evaluate(`(async()=>{document.querySelector('[aria-label="새로 만들기"]').click();for(let i=0;i<40&&!document.querySelector('.tab-context-menu');i++)await new Promise(r=>setTimeout(r,25));[...document.querySelectorAll('.tab-context-menu .tab-ctx-item')].find(b=>b.textContent.trim()==='새 탭').click();})()`);
 await wait(`[...document.querySelectorAll('.pre-split-card')].some(c=>c.querySelector('.pre-split-label')?.textContent==='1x2')`);
 await evaluate(`[...document.querySelectorAll('.pre-split-card')].find(c=>c.querySelector('.pre-split-label').textContent==='1x2').click()`);
 for(let n=1;n<=2;n++){await wait(`[...${active}.querySelectorAll('.empty-pill')].some(b=>b.innerText.includes('뷰어'))`);await evaluate(`[...${active}.querySelectorAll('.empty-pill')].find(b=>b.innerText.includes('뷰어')).click()`);await wait(`${active}.querySelectorAll('.view-pane').length===${n}`);}
 const dropInto=(index,path)=>evaluate(`(()=>{const dt=new DataTransfer();dt.setData('application/x-tiles-paths',${JSON.stringify(JSON.stringify([path]))});${active}.querySelectorAll('.view-pane')[${index}].dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`);
 await dropInto(0,left);await wait(`window.__pairQA.some(x=>x.name==='left')`);
 await dropInto(1,right);await wait(`window.__pairQA.some(x=>x.name==='right')`);
 check(await evaluate(`__pairQA.filter(x=>x.ok).map(x=>x.name).sort().join()==='left,right'&&${active}.querySelectorAll('.html-viewer-frame').length===2`),'two HTML viewers open at once both load their files');
 await evaluate(`[...${active}.querySelectorAll('.view-pane')[0].querySelectorAll('.html-viewer-toolbar button')].find(b=>b.textContent==='새로고침').click()`);
 await wait(`window.__pairQA.filter(x=>x.name==='left').length>1`);
 check(await evaluate(`__pairQA.filter(x=>x.name==='left').at(-1).ok&&${active}.querySelectorAll('.html-viewer-frame').length===2`),'refreshing one of two viewers loads its files again');
 // The frame may not move itself anywhere its policy does not go with it (2026-12-07: a page that moved
 // to an asset:// address read files of any folder). A page of its own folder still opens, with the policy.
 const moveDir=join(root,'move');mkdirSync(moveDir);
 const moveFile=join(moveDir,'move.html'),hereSvg=join(moveDir,'here.svg');
 copyFileSync(join(root,'shared.svg'),hereSvg);
 writeFileSync(moveFile,`<!doctype html><html><head><meta charset="utf-8"></head><body><img src="http://127.0.0.1:1/plain.png"><script>
addEventListener('load',()=>{
 parent.postMessage({type:'html-native-move',step:'loaded',href:location.href},'*');
 setTimeout(()=>location.replace('http://asset.localhost/'+${JSON.stringify(encodeURIComponent(moveFile))}),200);
 setTimeout(()=>{parent.postMessage({type:'html-native-move',step:'stayed',href:location.href},'*');location.replace('next.html');},1500);
});</script></body></html>`);
 writeFileSync(join(moveDir,'next.html'),`<!doctype html><html><head><meta charset="utf-8"></head><body><script>
const done=asset=>parent.postMessage({type:'html-native-move',step:'next',href:location.href,asset},'*');
const img=new Image();img.onload=()=>done('loaded');img.onerror=()=>done('refused');img.src='http://asset.localhost/'+${JSON.stringify(encodeURIComponent(hereSvg))};
</script></body></html>`);
 await evaluate(`window.__moveQA=[];addEventListener('message',e=>{if(e.data?.type==='html-native-move')__moveQA.push(e.data);})`);
 await dropInto(0,moveFile);
 await wait(`window.__moveQA.some(x=>x.step==='next')`);
 const moves=await evaluate('window.__moveQA');
 check(moves.some(x=>x.step==='stayed'&&x.href==='about:srcdoc')&&!moves.some(x=>x.href.startsWith('http://asset.localhost')),'the preview frame cannot move itself to an asset:// address');
 const leftNotes=`${active}.querySelectorAll('.view-pane')[0]`;
 await wait(`${leftNotes}.querySelector('.html-viewer-notice[data-blocked="pages"]')?.textContent.includes('asset.localhost')`);
 check(true,'the viewer says the move was kept out');
 await wait(`${leftNotes}.querySelector('.html-viewer-notice[data-blocked="pictures"]')?.textContent.includes('http://127.0.0.1:1/plain.png')`);
 check(true,'a plain-http picture is refused and the viewer says so');
 const next=moves.find(x=>x.step==='next');
 check(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/.*\/move\/next\.html$/.test(next.href)&&next.asset==='refused','a page of the same folder opens in the preview and carries its policy (no asset:// there either)');
 writeFileSync(join(root,'results.json'),JSON.stringify({passed:true,checks,result},null,2));
}catch(error){
 console.log('HTML QA STATE',await evaluate(`({text:document.querySelector('.view-pane')?.innerText,frame:document.querySelector('.html-viewer-frame')?.outerHTML,received:window.__htmlQA})`));
 // What the page in the frame reported (console.log above only shows [Object] for it).
 console.log('HTML QA RECEIVED',JSON.stringify(await evaluate('window.__htmlQA')));
 console.log('HTML QA PAIR',JSON.stringify(await evaluate('window.__pairQA??null')));
 console.log('FRAMES',JSON.stringify(await command('Page.getFrameTree')));
 throw error;
}finally{socket.close();}
