// The Word viewer in the real app: a picture stored as an EMF metafile is sent to the app's Rust
// command (metafile_to_png, binary body + x-width header) and replaced by the PNG that comes back.
// The browser QA (docx-layout.qa.mjs) can only fake that command; this checks the real call.
import {fileURLToPath} from 'node:url';
import {existsSync,mkdtempSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';

if(process.env.NATIVE_QA_ISOLATED!=='1')throw Error('Use scripts/test-explorer-native.mjs with an isolated app profile');
const form=fileURLToPath(new URL('./.fixtures/form.docx',import.meta.url));
if(!existsSync(form))throw Error('Missing app/tests/.fixtures/form.docx: run python app/tests/make-document-fixtures.py');
// form.docx's EMF has only a real header (enough for the browser QA, which fakes the conversion);
// GDI has nothing to draw in it. Put a real one in a copy: a steel-blue rectangle drawn by GDI+.
const root=mkdtempSync(fileURLToPath(new URL('../../.cache/docx-metafile-native-',import.meta.url)));
const file=join(root,'metafile.docx');
const script=join(root,'make.ps1');
writeFileSync(script,`param($src,$dst)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$bmp=New-Object System.Drawing.Bitmap 1,1;$ref=[System.Drawing.Graphics]::FromImage($bmp);$hdc=$ref.GetHdc()
$ms=New-Object System.IO.MemoryStream
$mf=New-Object System.Drawing.Imaging.Metafile($ms,$hdc,(New-Object System.Drawing.RectangleF 0,0,200,100),[System.Drawing.Imaging.MetafileFrameUnit]::Pixel,[System.Drawing.Imaging.EmfType]::EmfOnly)
$ref.ReleaseHdc($hdc);$g=[System.Drawing.Graphics]::FromImage($mf);$g.Clear([System.Drawing.Color]::White);$g.FillRectangle((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(70,130,180))),0,0,200,100);$g.Dispose();$mf.Dispose()
$bytes=$ms.ToArray()
Copy-Item $src $dst -Force
$zip=[System.IO.Compression.ZipFile]::Open($dst,'Update');$zip.GetEntry('word/media/image1.emf').Delete();$entry=$zip.CreateEntry('word/media/image1.emf');$out=$entry.Open();$out.Write($bytes,0,$bytes.Length);$out.Dispose();$zip.Dispose()
$bytes.Length`);
const emfBytes=Number(execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',script,form,file],{encoding:'utf8',windowsHide:true}).trim());
if(!(emfBytes>88))throw Error('Could not make a real EMF: '+emfBytes);
const port=Number(process.env.NATIVE_CDP_PORT);let target;
for(let i=0;i<100&&!target;i++){
 try{target=(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.type==='page'&&t.title==='tiles-explorer');}catch{}
 if(!target)await new Promise(resolve=>setTimeout(resolve,100));
}
if(!target)throw Error('Isolated native app not found');
const socket=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
const pending=new Map();let id=0;
socket.onmessage=({data})=>{const m=JSON.parse(data),r=pending.get(m.id);if(r){pending.delete(m.id);m.error?r.reject(Error(m.error.message)):r.resolve(m.result);}};
const command=(method,params={})=>new Promise((resolve,reject)=>{const next=++id;pending.set(next,{resolve,reject});socket.send(JSON.stringify({id:next,method,params}));});
const evaluate=async expression=>{const r=await command('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.result?.description??r.exceptionDetails.text);return r.result.value;};
const wait=async(expression,tries=100)=>{for(let i=0;i<tries;i++){if(await evaluate(`Boolean(${expression})`))return;await new Promise(resolve=>setTimeout(resolve,100));}throw Error(`Timeout: ${expression}`);};
// Every blob picture of the document, by its first bytes.
// Every blob picture of the document, by its first bytes, with the colour in its middle.
const pictures=`(async()=>{const out=[];for(const p of document.querySelectorAll('.dx-host img[src^="blob:"], .dx-host image[href^="blob:"]')){const src=p.getAttribute('src')??p.getAttribute('href');const b=new Uint8Array(await (await fetch(src)).arrayBuffer());const png=b[0]===0x89&&b[1]===0x50&&b[2]===0x4e&&b[3]===0x47;const emf=b.length>=44&&b[0]===1&&b[40]===0x20&&b[41]===0x45&&b[42]===0x4d&&b[43]===0x46;const wmf=(b[0]===0xd7&&b[1]===0xcd)||(b[0]<=2&&b[2]===9&&b[3]===0);let middle=null;if(png&&p instanceof HTMLImageElement&&p.naturalWidth>1){const c=document.createElement('canvas');c.width=p.naturalWidth;c.height=p.naturalHeight;const x=c.getContext('2d');x.drawImage(p,0,0);middle=[...x.getImageData(c.width>>1,c.height>>1,1,1).data].slice(0,3);}out.push({kind:png?'png':emf?'emf':wmf?'wmf':'other',bytes:b.length,shown:Math.round(p.getBoundingClientRect().width),natural:p instanceof HTMLImageElement?p.naturalWidth:null,middle});}return out;})()`;
try{
 await wait(`document.querySelector('[aria-label="새로 만들기"]')`);
 await evaluate(`(async()=>{document.querySelector('[aria-label="새로 만들기"]').click();for(let i=0;i<40&&!document.querySelector('.tab-context-menu');i++)await new Promise(r=>setTimeout(r,25));[...document.querySelectorAll('.tab-context-menu .tab-ctx-item')].find(b=>b.textContent.trim()==='새 탭').click();})()`);await wait(`document.querySelector('.pre-split-card')`);
 await evaluate(`document.querySelector('.pre-split-card').click()`);await wait(`[...document.querySelectorAll('.empty-pill')].some(b=>b.innerText.includes('뷰어'))`);
 await evaluate(`([...document.querySelectorAll('.empty-pill')].find(b=>b.innerText.includes('뷰어'))).click()`);await wait(`document.querySelector('.view-pane')`);
 await evaluate(`(()=>{const dt=new DataTransfer();dt.setData('application/x-tiles-paths',${JSON.stringify(JSON.stringify([file]))});document.querySelector('.view-pane').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`);
 await wait(`document.querySelector('.dv-page-total')&&document.querySelectorAll('section.docx').length>1`,200);
 // Conversion runs after drawing; give it up to 15 s.
 let seen=[];
 for(let i=0;i<75;i++){seen=await evaluate(pictures);if(seen.some(p=>p.kind==='png')&&!seen.some(p=>p.kind==='emf'||p.kind==='wmf'))break;await new Promise(resolve=>setTimeout(resolve,200));}
 console.log('pictures',JSON.stringify(seen));
 if(seen.some(p=>p.kind==='emf'||p.kind==='wmf'))throw Error('A metafile picture was not converted: '+JSON.stringify(seen));
 // The converted picture: the steel-blue one (the document's other picture is a 1x1 bitmap).
 const png=seen.find(p=>p.kind==='png'&&p.natural>1);
 if(!png)throw Error('No converted PNG picture is shown: '+JSON.stringify(seen));
 if(png.natural<png.shown)throw Error('The PNG is smaller than the picture on screen: '+JSON.stringify(png));
 const [r,g,b]=png.middle??[];
 if(!(Math.abs(r-70)<=8&&Math.abs(g-130)<=8&&Math.abs(b-180)<=8))throw Error('The converted picture does not show the drawn colour: '+JSON.stringify(png));
 console.log('PASS an EMF picture in a Word document is converted to PNG by the app and shown',JSON.stringify(png));
}finally{socket.close();}
