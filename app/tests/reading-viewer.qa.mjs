import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
export async function runReadingViewerQA(page,output){
 const {evaluate:e,command:c}=page;
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const assert=(ok,message)=>{if(!ok)throw Error(message);};
 const wait=async expression=>{for(let i=0;i<150;i++){if(await e(`Boolean(${expression})`))return;await pause(60);}throw Error('Timeout: '+expression);};
 const root="document.querySelector('[data-pane-id=p0]')",scroll=`${root}.querySelector('.mk-preview-scroll')`;
 const click=async selector=>{await e(`document.querySelector(${JSON.stringify(selector)}).click();true`);await pause(50);};
 await c('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
 await wait('document.querySelectorAll(".mk-reading-view pre code").length===2&&document.querySelector(".mk-preview-body table")');
 const callsBefore=await e('workspaceQA.calls.filter(command=>command==="read_text_file"||command==="read_file").length');
 assert(await e(`${scroll}.scrollWidth>${scroll}.clientWidth+200`),'long text needs a viewport horizontal scrollbar');
 await e(`${scroll}.scrollLeft=250;true`);assert(await e(`${scroll}.scrollLeft>100`),'text scrolls horizontally');
 const initialFont=await e(`parseFloat(getComputedStyle(${root}.querySelector('pre code')).fontSize)`);
 const point=await e(`(()=>{const r=${scroll}.getBoundingClientRect();return{x:r.left+100,y:r.top+60};})()`);
 await c('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaX:0,deltaY:-100,modifiers:2});await pause(150);
 assert(await e(`${root}.querySelector('.mk-reading-reset').textContent==='110%'`),'Ctrl+wheel zooms only the text');
 assert(await e(`parseFloat(getComputedStyle(${root}.querySelector('pre code')).fontSize)>${initialFont}`),'zoom changes rendered font size');
 assert(await e(`document.querySelector('[data-pane-id=p1] .mk-reading-reset').textContent==='100%'&&getComputedStyle(document.querySelector('.app-shell')).zoom==='1'`),'other pane and app zoom stay unchanged');
 await click('[data-pane-id=p0] [aria-label="자동 줄바꿈"]');
 assert(await e(`${scroll}.scrollWidth<=${scroll}.clientWidth+2`),'wrap mode removes long-line horizontal overflow');
 await click('[data-pane-id=p0] [aria-label="자동 줄바꿈"]');
 assert(await e(`${scroll}.scrollWidth>${scroll}.clientWidth+200`),'disabling wrap restores original lines');
 await click('[data-pane-id=p0] [aria-label="텍스트 배율 초기화"]');
 await c('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaX:0,deltaY:150,modifiers:0});await pause(150);
 assert(await e(`${scroll}.scrollTop>0&&${root}.querySelector('.mk-reading-reset').textContent==='100%'`),'normal wheel scrolls vertically without zoom');
 assert(await e(`workspaceQA.calls.filter(command=>command==='read_text_file'||command==='read_file').length===${callsBefore}`),'zoom/wrap never re-read files');
 const markdown="document.querySelector('[data-pane-id=p2] .mk-preview-scroll')";
 assert(await e(`${markdown}.scrollWidth>${markdown}.clientWidth`),'wide markdown tables remain horizontally accessible');
 // Palette open-timing check removed while command search is hidden (COMMAND_PALETTE_ENABLED in App.tsx).
 await c('Emulation.setDeviceMetricsOverride',{width:1366,height:768,deviceScaleFactor:1,mobile:false});
 await pause(120);
 assert(await e(`[...document.querySelectorAll('.mk-reading-controls')].every(bar=>{const pane=bar.closest('.pane-cell').getBoundingClientRect();return [...bar.querySelectorAll('button')].every(button=>{const r=button.getBoundingClientRect();return r.left>=pane.left&&r.right<=pane.right;});})`),'reading toolbar fits smaller four-pane layout');
 assert(await e('workspaceQA.forbidden.length===0'),'no native action outside the in-memory fixture');
 const result={passed:true,horizontalScroll:true,wrap:true,ctrlWheel:true,independentZoom:true,readCalls:callsBefore,smallToolbar:true,desktopInput:false};
 if(output){writeFileSync(join(output,'reading-viewer.json'),JSON.stringify(result,null,2));const png=await c('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});writeFileSync(join(output,'reading-viewer.png'),Buffer.from(png.data,'base64'));}
 return result;
}
