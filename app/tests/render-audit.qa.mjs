import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
export async function runRenderAuditQA(page,url,output){
 const {command:c,evaluate:e}=page,strict=process.env.BROWSER_QA_RENDER_STRICT!=='0';
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const assert=(ok,message)=>{if(!ok)throw Error(message);};
 const wait=async expression=>{for(let i=0;i<150;i++){if(await e(`Boolean(${expression})`))return;await pause(60);}throw Error('Timeout: '+expression);};
 const reset=()=>e('window.__renderMetrics={};true');
 const snapshot=()=>e('({...window.__renderMetrics})');
 const point=selector=>e(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()`);
 async function click(selector,count=1){const p=await point(selector);await c('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:count});await c('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount:count});await pause(100);}
 await c('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
 await c('Page.navigate',{url});await c('Page.bringToFront');
 await wait('document.querySelectorAll(".fe-list-row").length>=4');await pause(250);
 await reset();await click('[data-pane-id=p0] .fe-list-row');await pause(150);const selection=await snapshot();
 await reset();await click('[data-pane-id=p0] .fe-list-row',2);
 await wait(`document.querySelector('[data-pane-id=p0] .fe-root').dataset.currentPath.endsWith('01_기획')`);await pause(150);const navigation=await snapshot();
 if(strict){
   assert(!Object.entries(selection).some(([key,value])=>key.startsWith('FileTree:')&&value),'file selection must not re-render folder trees');
   for(const id of ['p1','p2','p3'])assert(!navigation['FolderPane:'+id],'navigation must not render sibling '+id);
 }
 await c('Page.navigate',{url:url+'?reading=1'});await c('Page.bringToFront');
 await wait('document.querySelectorAll(".mk-reading-view pre code").length===2');await pause(250);
 await e(`document.querySelector('[data-pane-id=p0] [aria-label="텍스트 확대"]').click();true`);await pause(60);
 const reads=await e('workspaceQA.calls.filter(command=>command==="read_text_file"||command==="read_file").length');
 await reset();await click('[data-pane-id=p3] .fe-list-row',2);
 await wait(`document.querySelector('[data-pane-id=p3] .fe-root').dataset.currentPath.endsWith('01_기획')`);await pause(150);const viewNavigation=await snapshot();
 if(strict)for(const id of ['p0','p1','p2'])assert(!viewNavigation['ViewPane:'+id],'folder navigation must not render unchanged viewer '+id);
 assert(await e(`document.querySelector('[data-pane-id=p0] .mk-reading-reset').textContent==='110%'`),'viewer local zoom must survive sibling navigation');
 assert(await e(`workspaceQA.calls.filter(command=>command==='read_text_file'||command==='read_file').length===${reads}`),'no sibling viewer re-read');
 await e(`document.querySelector('.title-settings-btn').click();true`);await wait('document.querySelector(".settings-dialog[open]")');
 await e(`document.querySelector('#settings-tab-appearance').click();true`);await pause(50);await reset();
 await e(`[...document.querySelectorAll('.theme-card')].find(button=>button.textContent.trim()==='기본 라이트').click();true`);
 await wait(`document.querySelector('.app-shell').dataset.theme==='classic-light'`);await pause(100);const themeChange=await snapshot();
 if(strict){assert(themeChange['ViewPane:p0']>0&&themeChange['ViewPane:p1']>0,'theme changes must still update viewers');assert(themeChange['FolderPane:p3']>0,'theme changes must still update folders');}
 assert(await e('workspaceQA.forbidden.length===0'),'no external/native action');
 const result={passed:true,strict,selection,navigation,viewNavigation,themeChange,zoomPreserved:true,desktopInput:false};
 if(output)writeFileSync(join(output,'render-audit.json'),JSON.stringify(result,null,2));return result;
}
