import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

// Group colors, menu keyboard navigation and the titlebar guard on the real App
// (vertical v2 rail). Mocked IPC only; choosing a terminal is never triggered.
export async function runFeatureAdditionsQA(page,url,output){
 const {command:c,evaluate:e}=page;
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const assert=(ok,message)=>{if(!ok)throw Error(message);};
 const wait=async expression=>{for(let i=0;i<150;i++){if(await e(`Boolean(${expression})`))return;await pause(60);}throw Error('Timeout: '+expression);};
 const shot=async name=>{if(output){const png=await c('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});writeFileSync(join(output,`feature-additions-${name}.png`),Buffer.from(png.data,'base64'));}};
 const codes={ArrowDown:40,ArrowUp:38,ArrowLeft:37,ArrowRight:39,Home:36,End:35,Enter:13,Escape:27,F1:112};
 const key=async name=>{const k=name==='Enter'?{text:'\r'}:{};await c('Input.dispatchKeyEvent',{type:'keyDown',key:name,code:name,windowsVirtualKeyCode:codes[name],...k});await c('Input.dispatchKeyEvent',{type:'keyUp',key:name,code:name,windowsVirtualKeyCode:codes[name]});await pause(80);};
 const click=async selector=>{const p=await e(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error('Missing '+${JSON.stringify(selector)});const r=el.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;if(!el.contains(document.elementFromPoint(x,y)))throw Error('Covered/clipped '+${JSON.stringify(selector)});return{x,y};})()`);
  await c('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:1});await c('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount:1});await pause(100);};
 const active=()=>e(`document.activeElement?.getAttribute('aria-label')||document.activeElement?.textContent?.trim()||document.activeElement?.tagName`);
 const project='.tab-group:has([aria-label="프로젝트 그룹 색상 변경"])';
 const result={};

 await c('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
 await c('Page.navigate',{url:`${url}?empty=1`});await c('Page.bringToFront');
 await wait(`document.querySelectorAll('.fe-list-row').length>=4&&document.querySelector('.tab-bar-vertical')&&document.querySelector('.empty-chooser')`);
 await pause(200);

 // Titlebar: outside Tauri the maximize button keeps its label and makes no window IPC.
 assert(await e(`document.querySelector('.titlebar [aria-label="최대화 / 복원"]')!==null`),'maximize button label');
 assert(await e(`!workspaceQA.calls.some(command=>command.startsWith('plugin:window'))`),'titlebar must not call window IPC outside Tauri');
 result.titlebarGuard=true;

 // Legacy groups (saved before colors) render without data-color.
 assert(await e(`[...document.querySelectorAll('.tab-group')].every(group=>!group.dataset.color)`),'legacy groups must stay uncolored');
 const tabBefore=await e(`document.querySelector('.tab-item[aria-selected="true"]')?.dataset.tabId`);

 // Color picker: mouse open, keyboard choose, focus returns, persists to app state.
 await click('[aria-label="프로젝트 그룹 색상 변경"]');
 await wait(`document.querySelector('${project} .tab-group-colors')`);await pause(80);
 const picker=await e(`(()=>{const rail=document.querySelector('.tab-bar').getBoundingClientRect(),header=document.querySelector('${project} .tab-group-header').getBoundingClientRect();
  const swatches=[...document.querySelectorAll('${project} .tab-group-swatch')];
  const clipped=swatches.filter(s=>{const r=s.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;return !r.width||r.right>rail.right+1||r.bottom>header.bottom+1||document.elementFromPoint(x,y)!==s;}).map(s=>s.ariaLabel);
  const toggle=document.querySelector('${project} .tab-group-toggle').getBoundingClientRect(),colors=document.querySelector('${project} .tab-group-colors').getBoundingClientRect();
  const controlsOnHeaderLine=['.tab-group-rename','.tab-group-remove'].every(s=>{const b=document.querySelector('${project} '+s).getBoundingClientRect();return b.bottom<=colors.top+1&&Math.abs((b.top+b.bottom)/2-(toggle.top+toggle.bottom)/2)<8;});
  return{count:swatches.length,clipped,headerHeight:header.height,focused:document.activeElement?.ariaLabel,controlsOnHeaderLine};})()`);
 assert(picker.controlsOnHeaderLine,'rename/remove must stay on the header line above the swatch row');
 assert(picker.count===8,'eight swatches');
 assert(picker.clipped.length===0,'swatches clipped: '+picker.clipped.join(','));
 assert(picker.focused==='초록','first swatch focused for an uncolored group, got '+picker.focused);
 await shot('picker-open');
 await key('ArrowRight');assert(await active()==='파랑','ArrowRight moves to blue');
 await key('End');assert(await active()==='회색','End moves to gray');
 await key('Home');assert(await active()==='초록','Home moves to green');
 await key('ArrowLeft');assert(await active()==='회색','ArrowLeft wraps to gray');
 await key('Home');await key('ArrowRight');await key('Enter');
 await wait(`document.querySelector('${project}')?.dataset.color==='blue'&&!document.querySelector('.tab-group-colors')`);
 assert(await active()==='프로젝트 그룹 색상 변경','focus returns to the color button after choosing');
 await wait(`JSON.parse(localStorage.getItem('tiles-explorer:app:v1')||'{}').groups?.find(g=>g.id==='g0')?.color==='blue'`);
 assert(await e(`document.querySelector('.tab-item[aria-selected="true"]')?.dataset.tabId`)===tabBefore,'swatch keys must not move the selected tab');
 result.colorPick={keyboard:true,persisted:true,focusRestored:true};

 // Escape closes and restores focus; reopening focuses the current color.
 await click('[aria-label="프로젝트 그룹 색상 변경"]');await wait(`document.querySelector('.tab-group-colors')`);await pause(60);
 assert(await active()==='파랑','reopen focuses current color');
 await key('Escape');await wait(`!document.querySelector('.tab-group-colors')`);
 assert(await active()==='프로젝트 그룹 색상 변경','Escape returns focus to color button');

 // Legibility of the chosen color across all eight themes (non-text contrast vs rail).
 result.contrast=await e(`(()=>{
  const parse=s=>{const m=s.match(/[\\d.]+/g).map(Number);return m.length>=3?m.slice(0,3):null;};
  const lum=([r,g,b])=>{const f=v=>{v/=255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4;};return .2126*f(r)+.7152*f(g)+.0722*f(b);};
  const ratio=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
  const shell=document.querySelector('.app-shell'),original=shell.dataset.theme,group=document.querySelector('${project}'),out={};
  const probe=document.createElement('canvas').getContext('2d');
  const rgb=color=>{probe.fillStyle='#000';probe.fillStyle=color;probe.fillRect(0,0,1,1);return [...probe.getImageData(0,0,1,1).data].slice(0,3);};
  let bgEl=document.querySelector('.tab-bar');
  for(const theme of ['sumuk','ink','light','githublight','classic-light','classic-dark','vscode-light','vscode-dark']){
   shell.dataset.theme=theme;
   let bg=getComputedStyle(bgEl).backgroundColor;if(bg==='rgba(0, 0, 0, 0)')bg=getComputedStyle(shell).backgroundColor;
   const row={};
   for(const color of ['green','blue','purple','pink','red','orange','yellow','gray']){group.dataset.color=color;row[color]=+ratio(rgb(getComputedStyle(group.querySelector('.tab-group-folder')).color),rgb(bg)).toFixed(2);}
   out[theme]=row;
  }
  shell.dataset.theme=original;group.dataset.color='blue';return out;})()`);
 const weak=Object.entries(result.contrast).flatMap(([theme,row])=>Object.entries(row).filter(([,v])=>v<3).map(([color,v])=>`${theme}/${color}=${v}`));
 assert(weak.length===0,'group color below 3:1 non-text contrast: '+weak.join(', '));

 // Collapsed rail leaves only a thin edge strip; the tab list is hidden until hovered.
 await click('[aria-label="탭 영역 접기"]');await wait(`document.querySelector('.tab-rail-dock .tab-rail-collapsed')`);
 await new Promise(r=>setTimeout(r,400));const docked=await e(`(()=>{const dock=document.querySelector('.tab-rail-dock');return{width:dock.getBoundingClientRect().width,peek:dock.hasAttribute('data-peek'),hidden:getComputedStyle(dock.querySelector('.tab-bar')).visibility==='hidden'};})()`);
 result.collapsedOverflow=docked;
 assert(docked.width<20&&docked.hidden,'collapsed rail must be a hidden list behind a thin strip: '+JSON.stringify(docked));
 await shot('rail-collapsed');
 await new Promise(r=>setTimeout(r,400));await click('.tab-rail-handle');await wait(`document.querySelector('.tab-rail-dock[data-peek]')`);await new Promise(r=>setTimeout(r,250));await click('[aria-label="탭 영역 펼치기"]');await wait(`!document.querySelector('.tab-rail-collapsed')`);
 result.collapsedRail=true;

 // Header actions stay hidden until the header is hovered or focused (the stripe already shows the color).
 await e(`document.activeElement?.blur();true`);
 await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:900,y:600});await pause(80);
 const hiddenOpacity=await e(`getComputedStyle(document.querySelector('${project} .tab-group-color')).opacity`);
 const hp=await e(`(()=>{const r=document.querySelector('${project} .tab-group-header').getBoundingClientRect();return{x:r.left+20,y:r.top+r.height/2};})()`);
 await c('Input.dispatchMouseEvent',{type:'mouseMoved',...hp});await pause(80);
 const hoverOpacity=await e(`getComputedStyle(document.querySelector('${project} .tab-group-color')).opacity`);
 assert(hiddenOpacity==='0'&&hoverOpacity==='1','color button must appear only on header hover, got '+hiddenOpacity+'/'+hoverOpacity);
 assert(await e(`!document.querySelector('.tab-group-dot')`),'the always-visible color dot is removed');
 result.colorButtonOnHover=true;

 // EmptyChooser terminal menu: keyboard only, never picks an item (no PTY in QA).
 await e(`document.querySelector('.empty-chooser [aria-haspopup="menu"]').focus();true`);
 await key('ArrowDown');await wait(`document.querySelector('.empty-cli-menu')&&getComputedStyle(document.querySelector('.empty-cli-menu')).visibility!=='hidden'`);await pause(80);
 const items=await e(`[...document.querySelectorAll('.empty-cli-item')].map(b=>b.textContent.trim())`);
 assert(items.length>=2,'expected at least two shell items');
 assert(await active()===items[0],'ArrowDown on trigger focuses first item, got '+await active());
 await key('ArrowDown');assert(await active()===items[1],'ArrowDown moves');
 await key('End');assert(await active()===items.at(-1),'End');
 await key('ArrowDown');assert(await active()===items[0],'ArrowDown wraps');
 await key('ArrowUp');assert(await active()===items.at(-1),'ArrowUp wraps');
 assert(await e(`[...document.querySelectorAll('.empty-cli-item')].filter(b=>b.tabIndex===0).length===1`),'single roving tabindex');
 await shot('cli-menu');
 await key('Escape');await wait(`!document.querySelector('.empty-cli-menu')`);
 assert(await e(`document.activeElement===document.querySelector('.empty-chooser [aria-haspopup="menu"]')`),'Escape returns focus to trigger');
 await key('ArrowUp');await wait(`document.querySelector('.empty-cli-menu')&&getComputedStyle(document.querySelector('.empty-cli-menu')).visibility!=='hidden'`);await pause(80);
 assert(await active()===items.at(-1),'ArrowUp on trigger opens at last item');
 await key('Escape');await wait(`!document.querySelector('.empty-cli-menu')`);
 assert(await e(`document.querySelector('.tab-item[aria-selected="true"]')?.dataset.tabId`)===tabBefore,'menu keys must not leak to tab navigation');
 result.emptyChooserMenu={items,keyboard:true,focusRestored:true};

 assert(await e('workspaceQA.forbidden.length===0'),'unexpected native action: '+JSON.stringify(await e('workspaceQA.forbidden')));
 await shot('finished');

 // HTML viewer: dropping another file on a sandboxed HTML preview must open it.
 const p0Path=`JSON.parse(localStorage.getItem('tiles-explorer:app:v1')||'{}').tabs?.find(t=>t.id==='t0')?.layout.panes.find(p=>p.id==='p0')?.path`;
 const frameSel='[data-pane-id=p0] iframe.html-viewer-frame';
 const frameBlocked=()=>e(`getComputedStyle(document.querySelector('${frameSel}')).pointerEvents==='none'`);
 const pathsData=path=>({items:[{mimeType:'application/x-tiles-paths',data:JSON.stringify([path])}],dragOperationsMask:1});
 const centerOf=selector=>e(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
 async function openHtml(){
  await c('Page.navigate',{url:`${url}?html=1`});await c('Page.bringToFront');
  await wait(`document.querySelector('${frameSel}')&&document.querySelectorAll('.fe-list-row').length>=4`);await pause(300);
  return {frame:await centerOf(frameSel),other:await centerOf('[data-pane-id=p1] .fe-list-scroll')};
 }
 async function dragAcross(points,data){
  await c('Input.dispatchDragEvent',{type:'dragEnter',...points[0],data});
  for(const point of points){await c('Input.dispatchDragEvent',{type:'dragOver',...point,data});await pause(90);}
 }

 // 1) In-app drag (e.g. a file row from a folder pane) that crosses into the preview.
 let at=await openHtml();
 await dragAcross([at.other,at.frame,at.frame],pathsData('Q:\\QA\\notes.md'));
 assert(await frameBlocked(),'an in-app file drag must make the preview transparent to the drop');
 assert(await e(`document.querySelector('[data-pane-id=p0] .view-pane').classList.contains('drop-target')`),'pane must show its drop highlight over the preview');
 await shot('html-drag-over');
 await c('Input.dispatchDragEvent',{type:'drop',...at.frame,data:pathsData('Q:\\QA\\notes.md')});
 await wait(`${p0Path}==='Q:\\\\QA\\\\notes.md'`);
 await wait(`!document.querySelector('${frameSel}')`);

 // 2) Cancelled drag restores the interactive preview.
 at=await openHtml();
 await dragAcross([at.other,at.frame],pathsData('Q:\\QA\\notes.md'));
 assert(await frameBlocked(),'preview blocked during drag');
 await c('Input.dispatchDragEvent',{type:'dragCancel',...at.frame,data:pathsData('Q:\\QA\\notes.md')});
 await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:at.frame.x+5,y:at.frame.y});await pause(150);
 assert(!(await frameBlocked()),'preview must be interactive again after a cancelled drag');
 assert(await e(`${p0Path}==='Q:\\\\QA\\\\page.html'`),'cancelled drag must not change the pane');

 // 3) OS file drop entering straight over the preview (Explorer window on top of the app).
 at=await openHtml();
 const dropDir=output??tmpdir(),dropFile=join(dropDir,'os-drop.md');
 writeFileSync(dropFile,'# dropped\n');
 const filesData={items:[],files:[dropFile],dragOperationsMask:1};
 await dragAcross([at.frame,at.frame,at.frame],filesData);
 await c('Input.dispatchDragEvent',{type:'drop',...at.frame,data:filesData});
 await wait(`${p0Path}==='Q:\\\\QA\\\\os-drop.md'`);
 assert(await e(`workspaceQA.calls.includes('webview:external-files')`),'OS drop must resolve paths through the native bridge');
 await wait(`!document.querySelector('${frameSel}')`);
 await shot('html-dropped');
 assert(await e('workspaceQA.forbidden.length===0'),'unexpected native action after HTML drop: '+JSON.stringify(await e('workspaceQA.forbidden')));
 result.htmlViewerDrop={inAppDropFallsThrough:true,cancelRestores:true,osDropOverFrameOpens:true};

 // 4) A dropped folder has no viewer: a visible error instead of opening the hex viewer.
 at=await openHtml();
 await dragAcross([at.other,at.frame,at.frame],pathsData('Q:\\QA\\01_기획'));
 await c('Input.dispatchDragEvent',{type:'drop',...at.frame,data:pathsData('Q:\\QA\\01_기획')});
 await wait(`document.querySelector('[data-pane-id=p0] .view-drop-error')?.textContent.includes('폴더는 뷰어에서 열 수 없습니다')`);
 assert(await e(`${p0Path}==='Q:\\\\QA\\\\page.html'`),'a dropped folder must not replace the viewer file');
 await shot('folder-drop-error');

 // 5) A tab being reordered is not a file: panes don't highlight and the cursor shows "none".
 // Record the final dropEffect of every dragover inside the viewer pane (the iframe body has its own document).
 await e(`window.__qaDropEffects=[];window.addEventListener('dragover',event=>{if(event.target.closest?.('[data-pane-id=p0]'))window.__qaDropEffects.push(event.dataTransfer.dropEffect);});true`);
 const tabData={items:[{mimeType:'application/x-tiles-tab',data:'tab:t0'}],dragOperationsMask:16};
 const viewerBar=await centerOf('[data-pane-id=p0] .view-titlebar');
 await dragAcross([at.other,viewerBar,viewerBar,viewerBar],tabData);
 assert(!(await e(`document.querySelector('[data-pane-id=p0] .view-pane').classList.contains('drop-target')`)),'tab drag must not highlight a viewer pane');
 const effects=await e('window.__qaDropEffects');
 assert(effects.length>0&&effects.every(effect=>effect==='none'),'tab drag over panes must show dropEffect none, got '+effects.join(','));
 await c('Input.dispatchDragEvent',{type:'drop',...viewerBar,data:tabData});await pause(150);
 assert(await e(`${p0Path}==='Q:\\\\QA\\\\page.html'`),'a tab dropped on a pane must not change it');
 result.paneDrops={folderErrorVisible:true,tabDragRejected:true,effects:effects.length};

 // 6) Help popup stays inside the window at 125% UI zoom.
 await c('Page.navigate',{url:`${url}?empty=1&zoom=1.25`});await c('Page.bringToFront');
 await wait(`document.querySelector('.tab-bar-vertical')&&document.querySelector('.empty-chooser')`);await pause(200);
 await key('F1');await wait(`document.querySelector('.help-popup')`);await pause(150);
 const help=await e(`(()=>{const r=document.querySelector('.help-popup').getBoundingClientRect();return{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:innerWidth,height:innerHeight};})()`);
 assert(help.left>=0&&help.top>=0&&help.right<=help.width&&help.bottom<=help.height,'help popup must fit the viewport at 125%: '+JSON.stringify(help));
 await shot('help-125');
 result.helpPopupZoom=help;
 assert(await e('workspaceQA.forbidden.length===0'),'unexpected native action after drop/help checks: '+JSON.stringify(await e('workspaceQA.forbidden')));

 // 7) Merged cells: a left click never pops "병합 해제"; right-click opens it and unmerges.
 await c('Page.navigate',{url:`${url}?merged=1`});await c('Page.bringToFront');
 await wait(`document.querySelector('[data-pane-id="p2"].merged .empty-chooser')`);await pause(200);
 const cell=await e(`(()=>{const r=document.querySelector('[data-pane-id="p2"]').getBoundingClientRect();return{x:r.left+8,y:r.top+8};})()`);
 await c('Input.dispatchMouseEvent',{type:'mousePressed',...cell,button:'left',buttons:1,clickCount:1});
 await c('Input.dispatchMouseEvent',{type:'mouseReleased',...cell,button:'left',buttons:0,clickCount:1});await pause(150);
 assert(await e(`!document.querySelector('.selection-fab')`),'left click on a merged cell must not open the merge menu');
 await c('Input.dispatchMouseEvent',{type:'mousePressed',...cell,button:'right',buttons:2,clickCount:1});
 await c('Input.dispatchMouseEvent',{type:'mouseReleased',...cell,button:'right',buttons:0,clickCount:1});
 await wait(`document.querySelector('.selection-fab .fab-unmerge')`);
 assert(await e(`!document.querySelector('.selection-fab .fab-merge')`),'single merged cell offers only unmerge');
 await click('.selection-fab .fab-unmerge');
 await wait(`document.querySelectorAll('.pane-cell').length===4&&!document.querySelector('.pane-cell.merged')`);
 result.unmergeOnRightClick=true;

 const out={passed:true,...result,desktopInput:false};
 if(output)writeFileSync(join(output,'feature-additions.json'),JSON.stringify(out,null,2));
 return out;
}
