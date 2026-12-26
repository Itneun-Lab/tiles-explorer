// CDP input stays inside this owned browser target. No desktop input is used.
export async function runMediaInputQA(page){
 const pause=()=>new Promise(r=>setTimeout(r,150));
 const e=page.evaluate,c=page.command;
 const assert=(ok,label)=>{if(!ok)throw Error(label);};
 const point=async expr=>e(`(()=>{const el=${expr};if(!el)throw Error('Missing control');const r=el.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;if(!el.contains(document.elementFromPoint(x,y)))throw Error('Covered control: '+el.outerHTML);return{x,y};})()`);
 const click=async expr=>{const p=await point(expr);await c('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:1});await c('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount:1});await pause();};
 await e(`Object.assign(document.querySelector('#panel').style,{width:'700px',height:'450px',zoom:'1.25'});window.mediaQA.setTheme('githublight');true`);await pause();
 await click(`document.querySelector('button[title="사진 전체 맞춤"]')`);
 const geometry=()=>e(`(()=>{const r=document.querySelector('.pv-single-img').getBoundingClientRect(),c=document.querySelector('.pv-single-canvas').getBoundingClientRect();return{x:(r.left+r.right)/2,y:(r.top+r.bottom)/2,width:r.width,cx:(c.left+c.right)/2,cy:(c.top+c.bottom)/2};})()`);
 const before=await geometry();
 await c('Input.dispatchMouseEvent',{type:'mousePressed',x:before.cx,y:before.cy,button:'left',buttons:1,clickCount:1});
 await pause();
 await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:before.cx+60,y:before.cy+40,button:'left',buttons:1});await pause();
 await c('Input.dispatchMouseEvent',{type:'mouseReleased',x:before.cx+60,y:before.cy+40,button:'left',buttons:0,clickCount:1});await pause();
 const dragged=await geometry();
 assert(Math.abs(dragged.x-before.x-60)<3&&Math.abs(dragged.y-before.y-40)<3,'Photo pan must respect 125% UI scale');
 await c('Input.dispatchMouseEvent',{type:'mouseWheel',x:before.cx,y:before.cy,deltaY:-100,deltaX:0});await pause();
 const zoomed=await geometry(),ratio=zoomed.width/dragged.width;
 assert(ratio>1&&Math.abs(zoomed.x-zoomed.cx-(dragged.x-dragged.cx)*ratio)<3,'Panned photo must zoom about canvas center exactly once in StrictMode');
 await click(`document.querySelector('button[title="사진 전체 맞춤"]')`);
 await e(`Object.assign(document.querySelector('#panel').style,{width:'350px',height:'300px'});true`);await pause();
 await click(`document.querySelector('button[title="열기 및 보기 설정"]')`);
 assert(await e(`Boolean(document.querySelector('.media-options-content:popover-open'))`),'Real click must open media settings');
 const outside=await e(`(()=>{const el=document.querySelector('.pv-single-canvas'),r=el.getBoundingClientRect();const x=r.left+8,y=r.bottom-8;if(!el.contains(document.elementFromPoint(x,y)))throw Error('No exposed canvas at outside-click point');return{x,y};})()`);
 await c('Input.dispatchMouseEvent',{type:'mousePressed',...outside,button:'left',buttons:1,clickCount:1});
 await c('Input.dispatchMouseEvent',{type:'mouseReleased',...outside,button:'left',buttons:0,clickCount:1});await pause();
 assert(await e(`!document.querySelector('.media-options-content:popover-open')`),'Outside click must dismiss media settings');
 await e(`document.querySelector('.pv-single-img').src='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16000" height="100"><rect width="16000" height="100" fill="#356b83"/></svg>');true`);
 for(let i=0;i<40;i++){if(await e(`document.querySelector('.pv-single-img').naturalWidth===16000`))break;await pause();}await pause();
 await e(`document.querySelector('button[title="사진 원본 배율"]').click();true`);await pause();
 assert(await e(`document.querySelector('.dv-zoom-value').textContent==='100%'`),'Very wide image must reach true 100% beyond the usual fit-relative zoom limit');
 await e(`document.querySelector('button[title="사진 전체 맞춤"]').click();true`);await pause();
 return {panAt125:true,centerZoomAfterPan:true,realPointerMenu:true,wideImageActualSize:true};
}
