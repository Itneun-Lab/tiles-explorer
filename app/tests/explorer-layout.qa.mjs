import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

export async function runExplorerLayoutQA(page,url,output){
 const {evaluate:e,command:c}=page;
 const results=[],issues=[],checks=[];
 const pause=(ms=80)=>new Promise(resolve=>setTimeout(resolve,ms));
 const assert=(ok,label)=>{if(!ok)throw Error(label);checks.push(label);};
 async function wait(expression){for(let i=0;i<100;i++){if(await e(expression))return;await pause(60);}throw Error('Timeout: '+expression);}
 const root=i=>`document.querySelectorAll('.fe-root')[${i}]`;
 const button=(title,i=0)=>`[...${root(i)}.querySelectorAll('button')].find(el=>el.title===${JSON.stringify(title)})`;
 const row=(name,i=0)=>`[...${root(i)}.querySelectorAll('.fe-file-name,.fe-list-multi-name,.fe-tile-name,.fe-icon-name')].find(el=>el.textContent===${JSON.stringify(name)})?.closest('[data-index],[data-idx]')`;
 async function point(expr){return e(`(()=>{const el=(${expr});if(!el)throw Error('Missing target');el.scrollIntoView({block:'nearest',inline:'nearest'});const r=el.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;if(!r.width||!r.height||!el.contains(document.elementFromPoint(x,y)))throw Error('Target clipped/covered: '+el.outerHTML.slice(0,120));return{x,y};})()`);}
 async function click(expr,count=1){const p=await point(expr);await c('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:count});await c('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount:count});await pause();}
 async function key(key,code,modifiers=0){await c('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:code,modifiers});await c('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:code,modifiers});await pause();}
 async function shot(name){if(output){const result=await c('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});writeFileSync(join(output,name+'.png'),Buffer.from(result.data,'base64'));}}
 await c('Runtime.enable');await c('Page.enable');
 await c('Page.addScriptToEvaluateOnNewDocument',{source:`const compactNav=new URLSearchParams(location.search).get('nav')==='compact';localStorage.setItem('tiles-explorer:explorerPreferences',JSON.stringify({showExtensions:true,hiddenSections:[],collapsedSections:[],hiddenFavorites:[],navigation:compactNav?'compact':'tree',pinned:compactNav?Array.from({length:6},(_,i)=>({path:'Q:/QA/folder0'+(i+1),name:'프로젝트 자료 '+(i+1)})):[]}));localStorage.setItem('fe.viewPrefs',JSON.stringify({viewMode:'details',treeWidth:240,treeCollapsed:false}));`});
 async function navigate(count,width,height,theme='ink',zoom=1,nav='tree',extra=''){
  await c('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  await c('Page.navigate',{url:`${url}?count=${count}&theme=${theme}&zoom=${zoom}&nav=${nav}${extra}`});
  await wait(`document.querySelectorAll('.fe-root').length===${count}&&[...document.querySelectorAll('.fe-root')].every(root=>root.querySelector('.fe-list-row'))`);await pause(120);
 }
 const matrix=[
  [1,1400,900,'sumuk',1],[1,1400,900,'ink',1.25],[1,1100,760,'light',.85],
  [2,1400,900,'ink',1],[2,1100,760,'githublight',1],[2,720,700,'light',1],
  [4,1400,900,'ink',1],[4,1100,760,'sumuk',1.25],[4,720,700,'githublight',1],
  [4,720,700,'ink',1.25],[4,1400,900,'light',.85],
 ];
 for(const [count,width,height,theme,zoom] of matrix){
  const label=`${count}pane-${width}-${theme}-${zoom}`;
  try{
   await navigate(count,width,height,theme,zoom);
   const layout=await e(`(()=>{
    const bad=[],panes=[];
    for(const pane of document.querySelectorAll('.pane-cell')){
     const bounds=pane.getBoundingClientRect(),toolbar=pane.querySelector('.fe-toolbar'),list=pane.querySelector('.fe-list-scroll');
     for(const el of pane.querySelectorAll('.fe-toolbar button,.fe-toolbar input,.fe-toolbar select,.fe-address-bar > button,.fe-address-actions button')){
      const r=el.getBoundingClientRect();if(!r.width||!r.height)continue;
      if(r.left<bounds.left-1||r.right>bounds.right+1||r.top<bounds.top-1||r.bottom>bounds.bottom+1)bad.push({control:el.title||el.getAttribute('aria-label'),rect:r.toJSON(),pane:bounds.toJSON()});
     }
     panes.push({width:bounds.width,height:bounds.height,toolbar:toolbar.getBoundingClientRect().height,listHeight:list?.getBoundingClientRect().height});
     // New folder, view and filter share one row at every pane width; the edit icons and the display panel are gone.
     if(toolbar.getBoundingClientRect().height>pane.querySelector('.fe-filter-input').getBoundingClientRect().height*1.7)bad.push({toolbarRows:'expected a single toolbar row',height:toolbar.getBoundingClientRect().height});
     if(toolbar.querySelector('button[title="복사"],button[title="붙여넣기"],button[title="삭제"],button[title="이름 바꾸기"],button[title="잘라내기"],button[title="탐색기 표시 설정"]'))bad.push({toolbar:'removed buttons are still shown'});
     if(pane.querySelectorAll('.fe-address-actions button').length!==2||[...pane.querySelectorAll('.fe-address-actions button')].some(button=>button.textContent.trim()||!button.getBoundingClientRect().width))bad.push({addressActions:'expected two icon-only buttons (terminal, new window) in the address row'});
     const compact=pane.querySelector('.fe-view-compact')?.getBoundingClientRect().width>0;
     const expanded=pane.querySelector('.fe-view-expanded')?.getBoundingClientRect().width>0;
     if(compact===expanded)bad.push({viewControls:'expected exactly one visible view control'});
     if(!list||list.getBoundingClientRect().height<60)bad.push({contentTooShort:true});
     if(pane.querySelector('.fe-file-list').offsetWidth<120)bad.push({contentTooNarrow:true});
    }return{bad,panes};})()`);
   await shot(label);
   results.push({label,passed:false,...layout});
   assert(layout.bad.length===0,`${label}: controls fit inside panes (${JSON.stringify(layout.bad)})`);
   for(const [name,menuClass] of [['이 폴더에서 터미널 패널 열기','.cli-shell-menu'],['이 폴더에서 외부 쉘 실행','.run-shell-menu:not(.cli-shell-menu)']]){
    const trigger=`${root(0)}.querySelector('.fe-address-actions button[aria-label="${name}"]')`;
    await click(trigger);await wait(`Boolean(document.querySelector('${menuClass}'))`);
    const popup=await e(`(()=>{const el=document.querySelector('${menuClass}'),r=el.getBoundingClientRect();return{r:r.toJSON(),vw:innerWidth,vh:innerHeight,items:el.querySelectorAll('[role=menuitem]').length};})()`);
    if(menuClass==='.cli-shell-menu')await shot(label+'-terminal-menu');
    assert(popup.items>0&&popup.r.left>=-1&&popup.r.top>=-1&&popup.r.right<=popup.vw+1&&popup.r.bottom<=popup.vh+1,`${label}: ${name} menu remains in viewport (${JSON.stringify(popup)})`);
    await key('Escape',27);await wait(`!document.querySelector('${menuClass}')`);
    assert(await e(`document.activeElement===(${trigger})`),`${label}: Escape restores the ${name} trigger focus`);
   }
   if(count===4&&width===720&&zoom===1.25){
    assert(await e(`${root(0)}.querySelector('.fe-tree-panel').offsetWidth<240`),'narrow cells constrain the sidebar without replacing its preference');
    await c('Emulation.setDeviceMetricsOverride',{width:1400,height:900,deviceScaleFactor:1,mobile:false});await pause(120);
    assert(await e(`${root(0)}.querySelector('.fe-tree-panel').offsetWidth===240&&JSON.parse(localStorage.getItem('fe.viewPrefs')).treeWidth===240`),'sidebar restores saved width when space returns');
   }
   results.at(-1).passed=true;
  }catch(error){issues.push({label,error:String(error)});const entry=results.find(value=>value.label===label);if(entry)entry.error=String(error);else results.push({label,passed:false,error:String(error)});await shot(label+'-failure');}
 }
 try{
  await navigate(2,1400,900);
  // Display options are shared preferences set in the app's settings dialog (not part of this host): every pane follows.
  const names=index=>`[...${root(index)}.querySelectorAll('.fe-file-name')].map(el=>el.textContent)`;
  await e(`${root(0)}.querySelector('.fe-list-scroll').scrollTop=99999;${root(1)}.querySelector('.fe-list-scroll').scrollTop=99999`);await wait(`(${names(0)}).includes('sample.txt')&&(${names(1)}).includes('sample.txt')`);
  await e(`window.uiQA.preferences.update({showExtensions:false})`);
  await wait(`[0,1].every(index=>{const list=[...document.querySelectorAll('.fe-root')[index].querySelectorAll('.fe-file-name')].map(el=>el.textContent);return list.includes('sample')&&!list.includes('sample.txt');})`);
  assert(true,'extension visibility is one setting for every pane');
  await e(`window.uiQA.preferences.update({showExtensions:true})`);await wait(`(${names(0)}).includes('sample.txt')`);
  await e(`${root(0)}.querySelector('.fe-list-scroll').scrollTop=0;${root(1)}.querySelector('.fe-list-scroll').scrollTop=0`);
  await e(`window.uiQA.preferences.update({hiddenSections:['favorites']})`);await pause();
  assert(await e(`[...document.querySelectorAll('.fe-root')].every(root=>!root.querySelector('.fe-tree-node[data-tree-favorite]'))`),'navigation visibility synchronizes across panes');
  await e(`window.uiQA.preferences.restoreDefaultFavorites()`);await pause();
  assert(await e(`[...document.querySelectorAll('.fe-root')].every(root=>root.querySelector('.fe-tree-node[data-tree-favorite]'))`),'default favorite recovery shows the section again');
  const drive=`[...${root(0)}.querySelectorAll('.fe-tree-node')].find(node=>node.dataset.treePath===${JSON.stringify('Q:\\')})`;
  await click(drive);await key('ArrowRight',39);
  await wait(`[...${root(0)}.querySelectorAll('.fe-tree-node:not([data-tree-favorite])')].some(node=>node.dataset.treePath===${JSON.stringify('Q:\\QA')})`);
  await key('ArrowDown',40);await key('Enter',13);await wait(`Boolean(${row('folder01')})`);
  assert(await e(`!!document.activeElement.closest('.fe-tree')`),'tree expand, arrows and Enter retain tree focus');
  await e(`${root(0)}.querySelector('.fe-list-scroll').scrollTop=260`);await wait(`Boolean(${row('folder15')})`);
  await click(row('folder15'));const before=await e(`${root(0)}.querySelector('.fe-list-scroll').scrollTop`);
  await click(row('folder15'),2);await wait(`Boolean(${row('child.txt')})`);
  await click(button('뒤로'));await wait(`Boolean((${row('folder15')})?.matches('.fe-selected,.fe-row-sel'))`);
  assert(await e(`!!document.activeElement.closest('.fe-file-list')`),'history returns focus to list');
  assert(Math.abs(await e(`${root(0)}.querySelector('.fe-list-scroll').scrollTop`)-before)<2,'history restores scroll');
  await e(`${root(0)}.querySelector('.fe-list-scroll').scrollTop=99999`);await wait(`Boolean(${row('sample.txt')})`);
  await click(row('sample.txt'));await key('F2',113);await wait(`Boolean(${root(0)}.querySelector('.fe-rename-input'))`);
  await key('a',65,2);await c('Input.insertText',{text:'renamed-qa.txt'});await key('Enter',13);await wait(`Boolean(${row('renamed-qa.txt')})`);
  assert(await e(`window.uiQA.entries('Q:\\\\QA').some(e=>e.name==='renamed-qa.txt')`),'F2 rename updates virtual filesystem');
  // F6 (as in a browser), Alt+D and Ctrl+L (as in Windows Explorer) put the keyboard in the address bar with the whole path selected.
  for(const [name,code,modifiers,label] of [['F6',117,0,'F6'],['d',68,1,'Alt+D'],['l',76,2,'Ctrl+L']]){
   await click(row('renamed-qa.txt'));await key(name,code,modifiers);
   await wait(`document.activeElement===${root(0)}.querySelector('.fe-address-input')`);
   assert(await e(`(()=>{const input=document.activeElement;return input.value===${root(0)}.dataset.currentPath&&input.value.length>0&&input.selectionStart===0&&input.selectionEnd===input.value.length&&!${root(1)}.querySelector('.fe-address-input');})()`),`${label} selects the whole path in that pane's address bar only`);
   await key('Escape',27);await wait(`!${root(0)}.querySelector('.fe-address-input')`);
   assert(await e(`document.activeElement?.closest('.fe-root')===${root(0)}&&Boolean(document.activeElement.closest('.fe-file-list'))`),`Escape after ${label} returns the keyboard to the file list`);
  }
  // A path opened with Enter also hands the keyboard to the list, so the arrows work there at once. The folder
  // already shown is typed last: it doesn't reload, so the list's own focus-on-load can't be what moves it.
  for(const [target,label,shown,selects] of [['Q:\\QA\\folder15','another folder','child.txt','child.txt'],['Q:\\QA','the parent folder','folder01','folder01'],['Q:\\QA','the folder already shown','folder01','folder02']]){
   await key('l',76,2);await wait(`document.activeElement===${root(0)}.querySelector('.fe-address-input')`);
   await c('Input.insertText',{text:target});await key('Enter',13);
   await wait(`${root(0)}.dataset.currentPath===${JSON.stringify(target)}&&!${root(0)}.querySelector('.fe-address-input')&&Boolean(${row(shown)})`);
   await wait(`Boolean(document.activeElement?.closest('.fe-file-list'))`).catch(()=>{});
   assert(await e(`document.activeElement?.closest('.fe-root')===${root(0)}&&Boolean(document.activeElement.closest('.fe-file-list'))`),`Enter on ${label} in the address bar gives the keyboard to the file list`);
   await key('ArrowDown',40);await wait(`Boolean((${row(selects)})?.matches('.fe-selected'))`);
  }
  checks.push('an arrow right after the Enter selects in that list');
  await e(`${root(0)}.querySelector('.fe-list-scroll').scrollTop=99999`);await wait(`Boolean(${row('renamed-qa.txt')})`);
  await click(row('renamed-qa.txt'));
  await key('Delete',46,8);await wait(`Boolean(document.querySelector('.fe-confirm'))`);
  assert(await e(`document.activeElement?.textContent?.trim()==='취소'`),'permanent delete initially focuses cancel');
  // A click on the window's text gives the keyboard to the window itself; Tab and Shift+Tab from there stay in it.
  for(const [label,modifiers] of [['Shift+Tab',8],['Tab',0]]){
   await click(`document.querySelector('.fe-confirm .fe-modal-title')`);
   assert(await e(`document.activeElement===document.querySelector('.fe-confirm')`),'a click on the confirm text gives the keyboard to the window');
   await key('Tab',9,modifiers);
   assert(await e(`Boolean(document.activeElement?.closest('.fe-confirm'))&&document.activeElement.matches('button')`),`${label} after a click on the confirm window moves to its buttons`);
  }
  await shot('functional-delete-cancel');
  await click(`document.querySelector('.fe-confirm .fe-modal-actions button')`);
  assert(await e(`Boolean(${row('renamed-qa.txt')})&&!window.uiQA.calls.some(call=>call.command==='delete_items')`),'cancel permanent deletion never submits a delete request');
  await key('f',70,2);assert(await e(`document.activeElement===${root(0)}.querySelector('.fe-filter-input')`),'Ctrl+F focuses filter');
  await c('Input.insertText',{text:'renamed-qa'});await wait(`${root(0)}.querySelectorAll('.fe-list-row').length===1`);
  assert(await e(`${root(1)}.querySelectorAll('.fe-list-row').length>1`),'filter stays local to its pane');
  await key('Escape',27);await wait(`${root(0)}.querySelectorAll('.fe-list-row').length>1`);
  await e(`${root(0)}.querySelector('.fe-list-scroll').scrollTop=99999`);await wait(`Boolean(${row('renamed-qa.txt')})`);await click(row('renamed-qa.txt'));
  await key('c',67,2);await click(row('folder01',1),2);await wait(`Boolean(${row('child.txt',1)})`);
  await wait(`document.activeElement?.closest('.fe-root')===${root(1)}&&Boolean(document.activeElement.closest('.fe-file-list'))`);
  // A narrow pane, so the progress window has to fit a pane narrower than its usual width.
  await e(`${root(1)}.style.maxWidth='300px';true`);
  await key('v',86,2);
  // The copy progress shows, as in the standalone explorer, but covers only the pane that copies.
  await wait(`Boolean(${root(1)}.querySelector('.fe-modal-contained .fe-progress'))`);
  assert(await e(`(()=>{const own=${root(1)}.getBoundingClientRect(),cover=${root(1)}.querySelector('.fe-modal-contained').getBoundingClientRect();return !${root(0)}.querySelector('.fe-modal-backdrop')&&cover.left>=own.left-1&&cover.right<=own.right+1&&cover.top>=own.top-1&&cover.bottom<=own.bottom+1;})()`),'copy progress covers only its own pane');
  assert(await e(`(()=>{const own=${root(1)}.getBoundingClientRect(),box=${root(1)}.querySelector('.fe-modal-contained .fe-modal').getBoundingClientRect();return box.left>=own.left-1&&box.right<=own.right+1;})()`),'copy progress fits a narrow pane');
  // While it shows (at least 0.5 s) it keeps the keyboard, also after a click on it: Esc cancels, and
  // keys don't reach the list behind it. The pasted file is selected only after it closes.
  assert(await e(`Boolean(document.activeElement?.closest('.fe-modal-contained'))`),'copy progress keeps the keyboard while it shows');
  await click(`${root(1)}.querySelector('.fe-modal-contained .fe-modal-title')`);
  assert(await e(`Boolean(document.activeElement?.closest('.fe-modal-contained'))`),'a click on the copy progress leaves the keyboard in it');
  await key('Tab',9,8);
  assert(await e(`Boolean(document.activeElement?.closest('.fe-modal-contained'))`),'Shift+Tab after a click on the copy progress stays in it');
  await shot('functional-copy-progress');
  await wait(`Boolean(${row('renamed-qa.txt',1)})&&!document.querySelector('.fe-modal-backdrop')`);
  await e(`${root(1)}.style.maxWidth='';true`);
  const pastedState=`JSON.stringify({row:(${row('renamed-qa.txt',1)})?.className??null,active:document.activeElement?.className??null,pane:[...document.querySelectorAll('.fe-root')].indexOf(document.activeElement?.closest('.fe-root'))})`;
  try{await wait(`Boolean((${row('renamed-qa.txt',1)})?.matches('.fe-selected,.fe-row-sel'))&&Boolean(document.activeElement?.closest('.fe-file-list'))&&document.activeElement.closest('.fe-root')===${root(1)}`);}
  catch{throw Error('after the progress closes, the pasted copy is selected and the list has the keyboard: '+await e(pastedState));}
  checks.push('after the progress closes, the pasted copy is selected and the list has the keyboard');
  assert(await e(`Boolean(${row('renamed-qa.txt')})`),'copy/paste preserves source and creates destination');
  await shot('functional-copy-rename');
  // Trusted browser drag confined to this CDP target. No desktop cursor or OS drag.
  await click(button('상위 폴더',1));await wait(`Boolean(${row('folder02',1)})`);
  for(const [folder,modifiers] of [['folder02',2],['folder03',8]]){
  const from=await point(row('renamed-qa.txt')),to=await point(row(folder,1));
  const eventStart=page.events.length;
  await c('Input.setInterceptDrags',{enabled:true});
  try{
   await c('Input.dispatchMouseEvent',{type:'mouseMoved',...from});
   // Pick up first, then apply Ctrl/Shift at the destination. Chromium's
   // HTML fallback treats Shift-at-mousedown as text selection; Windows uses
   // the native bridge instead, which is outside this isolated browser host.
   await c('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',buttons:1,clickCount:1,modifiers:0});
   for(let step=1;step<=8;step++)await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+step*12,y:from.y+step*2,buttons:1,button:'left',modifiers:0});
   let data;
   for(let attempt=0;attempt<50&&!data;attempt++){data=page.events.slice(eventStart).find(event=>event.method==='Input.dragIntercepted')?.params.data;if(!data)await pause(50);}
   assert(Boolean(data),'trusted HTML drag starts on the selected file');
   const payload=JSON.parse(data.items.find(item=>item.mimeType==='application/x-tiles-paths')?.data||'[]');
   assert(payload.length===1&&payload[0].endsWith('renamed-qa.txt'),'drag contains one file, not the whole pane');
   await c('Input.dispatchDragEvent',{type:'dragEnter',...to,data,modifiers});
   await c('Input.dispatchDragEvent',{type:'dragOver',...to,data,modifiers});
   await wait(`Boolean(document.querySelector('.fe-folder-drop-target'))`);
   await shot('functional-drag-hover');
   await c('Input.dispatchDragEvent',{type:'drop',...to,data,modifiers});
   await c('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left',buttons:0,clickCount:1,modifiers});
   await wait(`window.uiQA.entries(${JSON.stringify('Q:\\QA\\'+folder)}).some(item=>item.name==='renamed-qa.txt')`);
   if(modifiers===8)await wait(`!(${row('renamed-qa.txt')})`);
   assert(await e(`Boolean(${row('renamed-qa.txt')})`) === (modifiers===2),`${modifiers===2?'Ctrl-drag copy preserves':'Shift-drag move removes'} source after successful drop`);
   // The pane's copy progress stays at least half a second; the next step uses that pane.
   await wait(`!document.querySelector('.fe-modal-backdrop')`);
  }finally{await c('Input.setInterceptDrags',{enabled:false});}
  }
  // Inside one folder: a plain drag does nothing, Ctrl+drag makes a duplicate (as in Windows Explorer).
  for(const modifiers of [0,2]){
   const transfers=()=>e(`window.uiQA.calls.filter(call=>call.command==='copy_items'||call.command==='move_items').length`);
   const before=await transfers();
   // Dropped on a file row (here its own), the destination is the folder shown.
   await click(row('long-file-name-for-toolbar-and-selection-check.txt'));
   const from=await point(row('long-file-name-for-toolbar-and-selection-check.txt')),to=from;
   const eventStart=page.events.length;
   await c('Input.setInterceptDrags',{enabled:true});
   try{
    await c('Input.dispatchMouseEvent',{type:'mouseMoved',...from});
    await c('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',buttons:1,clickCount:1,modifiers:0});
    for(let step=1;step<=8;step++)await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+step*12,y:from.y+step*2,buttons:1,button:'left',modifiers:0});
    let data;
    for(let attempt=0;attempt<50&&!data;attempt++){data=page.events.slice(eventStart).find(event=>event.method==='Input.dragIntercepted')?.params.data;if(!data)await pause(50);}
    assert(Boolean(data),`same folder: the drag starts (${modifiers?'Ctrl':'plain'})`);
    await c('Input.dispatchDragEvent',{type:'dragEnter',...to,data,modifiers});
    await c('Input.dispatchDragEvent',{type:'dragOver',...to,data,modifiers});await pause(120);
    await c('Input.dispatchDragEvent',{type:'drop',...to,data,modifiers});
    await c('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left',buttons:0,clickCount:1,modifiers});
    if(modifiers){
     await wait(`Boolean(${row('long-file-name-for-toolbar-and-selection-check - 복사본.txt')})`);
     const call=await e(`window.uiQA.calls.findLast(call=>call.command==='copy_items'||call.command==='move_items')`);
     assert(call.command==='copy_items'&&call.args.destination.endsWith('QA')&&call.args.sources.length===1&&await e(`Boolean(${row('long-file-name-for-toolbar-and-selection-check.txt')})`),'same folder: Ctrl+drag copies the file beside itself and keeps the original');
     await shot('functional-drag-duplicate');
     await wait(`!document.querySelector('.fe-modal-backdrop')`);
    }else{
     await pause(400);
     assert(await transfers()===before&&!(await e(`Boolean(${row('long-file-name-for-toolbar-and-selection-check - 복사본.txt')})`)),'same folder: a plain drag neither copies nor moves');
    }
   }finally{await c('Input.setInterceptDrags',{enabled:false});}
  }
  assert(await e('window.uiQA.forbidden.length===0'),'no unsupported/native/external action invoked');
  await navigate(1,1400,900,'ink',1.25);
  const start=await point(`${root(0)}.querySelector('.fe-splitter')`);
  const initial=await e(`${root(0)}.querySelector('.fe-tree-panel').offsetWidth`);
  await c('Input.dispatchMouseEvent',{type:'mousePressed',...start,button:'left',buttons:1,clickCount:1});
  await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:start.x+100,y:start.y,button:'left',buttons:1});
  await c('Input.dispatchMouseEvent',{type:'mouseReleased',x:start.x+100,y:start.y,button:'left',buttons:0,clickCount:1});await pause();
  assert(Math.abs(await e(`${root(0)}.querySelector('.fe-tree-panel').offsetWidth`)-initial-80)<2,'sidebar drag follows screen distance correctly at 125%');
 }catch(error){issues.push({label:'functional flow',error:String(error)});await shot('functional-failure');}
 // Compact navigation in the real Grid: no tree, one row of location buttons, a "more" menu when the pane is narrow.
 try{
  for(const [count,width,height,theme,zoom] of [[1,1400,900,'ink',1],[2,1100,760,'githublight',1],[4,720,700,'sumuk',1],[4,1100,760,'light',1.25]]){
   const label=`compact-${count}pane-${width}-${theme}-${zoom}`;
   await navigate(count,width,height,theme,zoom,'compact');
   await wait(`document.querySelectorAll('.fe-quickbar').length===${count}&&document.querySelectorAll('.fe-quick-chip').length===${count*4}&&document.querySelectorAll('.fe-quick-more').length===${count}`);await pause(250);
   const layout=await e(`(()=>{
    const bad=[],panes=[];
    for(const pane of document.querySelectorAll('.pane-cell')){
     const root=pane.querySelector('.fe-root'),bar=pane.querySelector('.fe-quickbar'),more=pane.querySelector('.fe-quick-more'),list=pane.querySelector('.fe-list-panel');
     const box=el=>el.getBoundingClientRect(),paneBox=box(pane),rootBox=box(root),barBox=box(bar),listBox=box(list);
     const chips=[...pane.querySelectorAll('.fe-quick-chip')],visible=chips.filter(chip=>!chip.dataset.overflow);
     if(pane.querySelector('.fe-tree-panel,.fe-splitter'))bad.push('tree still shown');
     if(pane.querySelector('button[title="폴더 트리 접기/펼치기"]'))bad.push('tree toggle still shown');
     if(barBox.left<paneBox.left-1||barBox.right>paneBox.right+1||barBox.height<20)bad.push({bar:barBox.toJSON(),pane:paneBox.toJSON()});
     if(Math.abs(listBox.left-rootBox.left)>1||Math.abs(listBox.right-rootBox.right)>1)bad.push({list:listBox.toJSON(),root:rootBox.toJSON()});
     if(barBox.bottom>listBox.top+1)bad.push('location buttons overlap the list');
     if(!visible.length||visible[0].textContent!=='내 PC')bad.push('내 PC is not the first visible location');
     for(const chip of visible){const r=box(chip);if(r.left<barBox.left||r.right>(more?box(more).left:barBox.right)+0.5||r.top<barBox.top||r.bottom>barBox.bottom)bad.push({chip:chip.textContent,rect:r.toJSON()});}
     if(visible.length<chips.length&&!more)bad.push('hidden locations without a menu button');
     if(!more||box(more).right>barBox.right+0.5)bad.push('menu button out of place');
     const toolbar=pane.querySelector('.fe-toolbar');
     if(bar.parentElement!==toolbar||toolbar.firstElementChild!==bar)bad.push('location buttons are not at the start of the toolbar row');
     if(box(toolbar).height>box(pane.querySelector('.fe-filter-input')).height*1.7)bad.push({toolbarRows:'expected a single toolbar row',height:box(toolbar).height});
     for(const el of toolbar.querySelectorAll(':scope > *')){const r=box(el);if(r.width&&(r.left<paneBox.left-1||r.right>paneBox.right+1))bad.push({outside:el.className,rect:r.toJSON()});}
     panes.push({width:Math.round(paneBox.width),visible:visible.length,hidden:8-visible.length,toolbar:Math.round(box(toolbar).height)});
    }
    return {bad,panes};
   })()`);
   results.push({label,passed:!layout.bad.length,...layout});
   if(layout.bad.length)issues.push({label,bad:layout.bad});
   await shot(label);
  }
  await navigate(4,720,700,'sumuk',1,'compact');
  await wait(`document.querySelectorAll('.fe-quick-more').length===4`);await pause(250);
  const shownNames=await e(`[...${root(0)}.querySelectorAll('.fe-quick-chip:not([data-overflow])')].map(chip=>chip.textContent)`);
  const hiddenNames=['내 PC','시험 폴더',...Array.from({length:6},(_,i)=>'프로젝트 자료 '+(i+1))].slice(shownNames.length);
  await click(`${root(0)}.querySelector('.fe-quick-more')`);
  await wait(`document.querySelector('.fe-quick-menu')?.matches(':popover-open')`);
  const menu=await e(`(()=>{const menu=document.querySelector('.fe-quick-menu'),r=menu.getBoundingClientRect(),color=getComputedStyle(menu).backgroundColor;return {items:[...menu.querySelectorAll('[role=menuitem]')].map(item=>item.textContent),inside:r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,opaque:color!=='transparent'&&!color.endsWith(', 0)'),focus:document.activeElement?.getAttribute('role')};})()`);
  assert(hiddenNames.length>0&&menu.items.join('|')===hiddenNames.join('|')&&menu.inside&&menu.opaque&&menu.focus==='menuitem','compact: the more menu lists the hidden locations inside the window and takes the focus');
  await shot('compact-menu');
  await click(`[...document.querySelectorAll('.fe-quick-menu [role=menuitem]')].at(-1)`);
  await wait(`${root(0)}.dataset.currentPath==='Q:/QA/folder06'&&!document.querySelector('.fe-quick-menu')`);
  assert(await e(`document.activeElement?.closest('.fe-file-list')!==null&&document.activeElement.closest('.fe-root')===${root(0)}`),'compact: a location from the menu opens in that pane and the list takes the keyboard');
  assert(await e(`${root(1)}.dataset.currentPath!=='Q:/QA/folder06'`),'compact: other panes stay where they were');
  await click(`${root(0)}.querySelector('.fe-quick-chip')`);
  await wait(`${root(0)}.dataset.currentPath===''&&${root(0)}.querySelector('.fe-quick-chip').matches('.fe-selected')`);
  assert(true,'compact: 내 PC opens the drive list with a real click');
  await shot('compact-this-pc');
 }catch(error){issues.push({label:'compact navigation',error:String(error)});await shot('compact-failure');}
 try{
  // Icons view: Ctrl+wheel enlarges the icons one size at a time, past the earlier limit of 80 up to
  // 256 pixels, never wider than the pane, and back down through the sizes into the tiles view.
  await navigate(4,1920,1080);
  await click(button('아이콘 보기'));
  await wait(`Boolean(${root(0)}.querySelector('.fe-icon-cell'))`);
  const state=()=>e(`(()=>{const pane=${root(0)},list=pane.querySelector('.fe-icons-virtual-scroll'),cells=[...pane.querySelectorAll('.fe-icon-cell')];
   if(!list||!cells.length)return {mode:pane.querySelector('.fe-tile-card')?'tiles':'other'};
   const view=list.getBoundingClientRect(),rects=cells.map(cell=>cell.getBoundingClientRect()),tops=[...new Set(rects.map(r=>Math.round(r.top)))].sort((a,b)=>a-b);
   return {mode:'icons',size:Number(cells[0].querySelector('svg').getAttribute('width')),width:list.clientWidth,cell:Math.round(rects[0].width),
    columns:rects.filter(r=>Math.round(r.top)===tops[0]).length,ratio:devicePixelRatio,
    cut:rects.some(r=>r.right>view.right+1||r.left<view.left-1),
    overlap:tops.some((top,i)=>i>0&&top-tops[i-1]<rects[0].height-1)};})()`);
  const wheel=async(direction,times=1)=>{
   const p=await point(`${root(0)}.querySelector('.fe-icon-cell,.fe-tile-card')`);
   for(let i=0;i<times;i++){await c('Input.dispatchMouseEvent',{type:'mouseWheel',...p,deltaX:0,deltaY:direction*-120,modifiers:2});await pause(70);}
  };
  const tidy=s=>s.mode==='icons'&&!s.cut&&!s.overlap&&s.ratio===1;
  let s=await state();
  assert(tidy(s)&&s.size===32&&s.cell===80,'icon zoom: the icons view starts at 32 pixels');
  await wheel(1);s=await state();
  assert(tidy(s)&&s.size===40,'icon zoom: one Ctrl+wheel notch gives the next size, rows keep apart');
  await wheel(1,6);s=await state();
  assert(tidy(s)&&s.size===96&&s.cell===136,'icon zoom: the sizes go on past 80');
  await wheel(1,12);s=await state();
  results.push({label:'icon zoom max',...s});
  assert(tidy(s)&&s.size===256&&s.cell===296,'icon zoom: the largest size is 256 pixels, and more notches change nothing');
  assert(s.columns===Math.floor((s.width-16)/300)&&s.columns>=2,'icon zoom: the large cells fill the row without being cut');
  await shot('icon-zoom-256');
  // A pane too narrow for the chosen size shows the largest size that fits; the choice comes back with the room.
  await c('Emulation.setDeviceMetricsOverride',{width:760,height:1080,deviceScaleFactor:1,mobile:false});
  await wait(`Number(${root(0)}.querySelector('.fe-icon-cell svg')?.getAttribute('width'))<256`);await pause(150);
  s=await state();
  results.push({label:'icon zoom narrow',...s});
  assert(tidy(s)&&s.cell+20<=s.width,'icon zoom: a narrow pane shows a smaller size, no cell is cut off');
  await shot('icon-zoom-narrow');
  await c('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
  await wait(`Number(${root(0)}.querySelector('.fe-icon-cell svg')?.getAttribute('width'))===256`);
  assert(tidy(await state()),'icon zoom: the chosen size returns when the pane is wide again');
  await wheel(-1,11);s=await state();
  assert(tidy(s)&&s.size===32,'icon zoom: eleven notches back reach the smallest size, still in the icons view');
  await wheel(-1);
  await wait(`Boolean(${root(0)}.querySelector('.fe-tile-card'))&&!${root(0)}.querySelector('.fe-icon-cell')`);
  assert(await e(`!${root(1)}.querySelector('.fe-tile-card,.fe-icon-cell')`),'icon zoom: one more notch goes to the tiles view, other panes keep their view');
 }catch(error){issues.push({label:'icon zoom',error:String(error),state:await e(`document.body.innerText.slice(0,300)`).catch(()=>null)});await shot('icon-zoom-failure');}
 try{
  // Going up ends at 내 PC: each place once, then the button is off. It used to continue to the
  // desktop folder and climb back to 내 PC without end.
  await navigate(1,1400,900);
  await click(row('folder01'),2);await wait(`/folder01$/.test(${root(0)}.dataset.currentPath)`);
  const up=`${button('상위 폴더')}`,place=()=>e(`${root(0)}.dataset.currentPath`);
  const visited=[await place()];
  for(let i=0;i<8&&!(await e(`${up}.disabled`));i++){
   const before=visited.at(-1);
   await click(up);await wait(`${root(0)}.dataset.currentPath!==${JSON.stringify(before)}`);await pause(150);
   visited.push(await place());
  }
  results.push({label:'up chain',visited});
  assert(visited.length===4&&new Set(visited).size===4&&visited.at(-1)==='','up: every level is visited once and the last one is 내 PC');
  assert(await e(`${up}.disabled&&${root(0)}.dataset.canUp==='false'&&${root(0)}.querySelector('.fe-breadcrumb').textContent.includes('내 PC')`),'up: the button is off at 내 PC');
  await click(`${root(0)}.querySelector('.fe-list-scroll')`);
  await key('ArrowUp',38,1);await pause(250);
  assert(await place()===''&&await e(`${root(0)}.dataset.canBack==='true'&&${root(0)}.dataset.canForward!=='true'`),'up: Alt+Up at 내 PC stays there and adds nothing to the history');
  await click(row('QA (Q:)')+`??[...${root(0)}.querySelectorAll('[data-index],[data-idx]')][0]`,2);
  await wait(`${root(0)}.dataset.currentPath!==''`);
  assert(await e(`!${up}.disabled&&${root(0)}.dataset.canUp==='true'`),'up: the button is on again inside a drive');
 }catch(error){issues.push({label:'up ends at this pc',error:String(error),place:await e(`${root(0)}?.dataset.currentPath`).catch(()=>null)});await shot('up-failure');}
 try{
  // Details view, like Windows Explorer: the divider on a column's right edge sizes that column only,
  // the columns to its right move with it, the list scrolls sideways when the row outgrows the pane,
  // and a double-click fits the column to its widest cell (rows that are not drawn included).
  for(const zoom of [1,1.25]){
   // The header click at the end sorts by 크기, and the sort is saved: start each round sorted by name.
   await e('(localStorage.clear(),true)');
   // 60 more files put the long file name far below the rows the list draws.
   await navigate(1,1400,900,'ink',zoom,'tree','&entries=60');
   const scroller=`${root(0)}.querySelector('.fe-details-scroll')`;
   const cols=()=>e(`(()=>{const pane=${root(0)},head=pane.querySelector('.fe-list-header'),line=pane.querySelector('[data-index] .fe-col-date').parentElement,list=pane.querySelector('.fe-details-scroll');
    const box=(el,name)=>el.querySelector('.fe-col-'+name).getBoundingClientRect();
    const widths=el=>Object.fromEntries(['name','size','type','date'].map(name=>[name,Math.round(box(el,name).width*10)/10]));
    const lefts=el=>Object.fromEntries(['name','size','type','date'].map(name=>[name,Math.round(box(el,name).left*10)/10]));
    return {head:widths(head),row:widths(line),headLeft:lefts(head),rowLeft:lefts(line),sort:head.textContent,first:pane.querySelector('[data-index]').textContent,
     scrollWidth:list.scrollWidth,clientWidth:list.clientWidth,
     handles:[...head.querySelectorAll('.fe-col-resize-handle')].map(handle=>{const r=handle.getBoundingClientRect();return Math.round((r.left+r.width/2)*10)/10;})};})()`);
   const handlePoint=index=>e(`(()=>{const r=${root(0)}.querySelectorAll('.fe-col-resize-handle')[${index}].getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
   const drag=async(index,dx)=>{
    const p=await handlePoint(index);
    await c('Input.dispatchMouseEvent',{type:'mouseMoved',...p});
    await c('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:1});
    for(let step=1;step<=6;step++)await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x+dx*step/6,y:p.y,button:'left',buttons:1});
    await pause(120);
    await c('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x+dx,y:p.y,button:'left',buttons:0,clickCount:1});
    await pause(150);
   };
   const fit=async index=>{
    const p=await handlePoint(index);
    await c('Input.dispatchMouseEvent',{type:'mouseMoved',...p});
    for(const clickCount of [1,2]){
     await c('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount});
     await c('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount});
    }
    await pause(200);
   };
   const near=(a,b)=>Math.abs(a-b)<=1.5,all=['name','size','type','date'];
   const aligned=v=>all.every(name=>near(v.head[name],v.row[name])&&near(v.headLeft[name],v.rowLeft[name]));
   const others=(a,b,changed)=>all.filter(name=>name!==changed).every(name=>near(a.head[name],b.head[name]));
   const start=await cols();
   results.push({label:'columns start '+zoom,...start});
   assert(start.handles.length===4&&['size','type','date'].every(name=>near(start.head[name],start.row[name]))&&start.scrollWidth<=start.clientWidth,`columns ${zoom}: four dividers, header and rows line up, no sideways scroll`);
   // 수정 날짜's own (new) divider, 50 pixels to the left: only 수정 날짜 narrows; 이름 does not fill the gap.
   await drag(3,-50);
   let now=await cols();
   results.push({label:'columns date '+zoom,...now});
   assert(near(now.head.date,start.head.date-50)&&others(now,start,'date')&&near(now.handles[3],start.handles[3]-50)&&aligned(now)&&now.sort===start.sort,`columns ${zoom}: the divider after 수정 날짜 sizes that column only and follows the pointer`);
   // The divider after 크기, 200 pixels to the right: 크기 grows, nothing shrinks, the later dividers move with it,
   // and the row outgrows the pane.
   const before=now;
   await drag(1,200);
   now=await cols();
   results.push({label:'columns size '+zoom,...now});
   assert(near(now.head.size,before.head.size+200)&&others(now,before,'size')&&near(now.handles[1],before.handles[1]+200)&&near(now.handles[2],before.handles[2]+200)&&aligned(now),`columns ${zoom}: widening 크기 pushes the columns after it instead of squeezing 이름`);
   assert(now.scrollWidth>now.clientWidth&&now.sort===start.sort&&now.first===start.first,`columns ${zoom}: the list scrolls sideways, and the drag does not sort`);
   // Scrolled sideways, the header follows the rows.
   await e(`(()=>{const list=${scroller};list.scrollLeft=list.scrollWidth;return true;})()`);await pause(150);
   now=await cols();
   results.push({label:'columns scrolled '+zoom,...now});
   assert(now.headLeft.date<before.headLeft.date+200-10&&aligned(now),`columns ${zoom}: scrolled sideways, header and rows still line up`);
   // Still scrolled to the right end (the divider after 유형 is in view): a column stops at its minimum
   // width (40 pixels before zoom).
   await drag(2,-(now.head.type+40*zoom));
   now=await cols();
   assert(near(now.head.type,40*zoom)&&aligned(now)&&now.sort===start.sort,`columns ${zoom}: a column stops at its minimum width, and the release sorts nothing`);
   // Fit 유형 back to its content: no cell or header is cut, and the double-click sorts nothing.
   await fit(2);
   now=await cols();
   const typeCut=await e(`[...${root(0)}.querySelectorAll('[data-index] .fe-col-type, .fe-list-header .fe-col-type')].filter(cell=>cell.scrollWidth>cell.clientWidth+1).length`);
   results.push({label:'columns fit type '+zoom,...now,typeCut});
   assert(now.head.type>40*zoom+5&&typeCut===0&&aligned(now)&&now.sort===start.sort,`columns ${zoom}: a double-click fits 유형 to its widest cell and header`);
   await e(`(()=>{${scroller}.scrollLeft=0;return true;})()`);await pause(150);
   now=await cols();
   // Fit shrinks too: the widened 크기 goes back to what its cells need.
   const sizeBefore=now.head.size;
   await fit(1);
   now=await cols();
   const sizeCut=await e(`[...${root(0)}.querySelectorAll('[data-index] .fe-col-size, .fe-list-header .fe-col-size')].filter(cell=>cell.scrollWidth>cell.clientWidth+1).length`);
   assert(now.head.size<sizeBefore-100&&sizeCut===0&&aligned(now),`columns ${zoom}: fitting a too wide column narrows it to its content`);
   // 이름: narrowed to its minimum the long file name at the bottom is cut. It is not drawn while the
   // list is at the top, and fitting still makes it whole.
   await drag(0,-(now.head.name-60*zoom));
   now=await cols();
   assert(near(now.head.name,120*zoom),`columns ${zoom}: 이름 stops at its minimum width`);
   const longRow=`[...${root(0)}.querySelectorAll('[data-index]')].find(row=>row.textContent.includes('long-file-name-for-toolbar'))`;
   const drawn=await e(`(()=>{const list=${scroller},rows=[...${root(0)}.querySelectorAll('[data-index]')];return {top:list.scrollTop,height:list.scrollHeight,client:list.clientHeight,count:rows.length,first:rows[0]?.dataset.index,last:rows.at(-1)?.dataset.index,long:Boolean(${longRow})};})()`);
   assert(!drawn.long,`columns ${zoom}: the long name is off screen before the fit ${JSON.stringify(drawn)}`);
   await fit(0);
   await e(`(()=>{const list=${scroller};list.scrollTop=list.scrollHeight;return true;})()`);await pause(250);
   const longName=await e(`(()=>{const name=(${longRow})?.querySelector('.fe-file-name');return name?{scroll:name.scrollWidth,client:name.clientWidth}:null;})()`);
   now=await cols();
   const bottom=await e(`(()=>{const list=${scroller},rows=[...${root(0)}.querySelectorAll('[data-index]')];return {top:list.scrollTop,height:list.scrollHeight,client:list.clientHeight,last:rows.map(r=>r.dataset.index).slice(-3),lastText:rows.at(-1)?.textContent};})()`);
   results.push({label:'columns fit name '+zoom,...now,longName,bottom});
   assert(longName&&longName.scroll<=longName.client+1&&aligned(now),`columns ${zoom}: fitting 이름 counts rows that were not drawn`);
   await e(`(()=>{${scroller}.scrollTop=0;return true;})()`);await pause(150);
   await click(`${root(0)}.querySelector('.fe-list-header .fe-col-size')`);
   assert((await cols()).sort!==start.sort,`columns ${zoom}: a click on a header still sorts`);
  }
  await shot('columns-resized');
 }catch(error){issues.push({label:'column resize',error:String(error)});await shot('columns-failure');}
 try{
  // Right-button drag (Windows Explorer's drop menu): items dragged with the right button to a folder in
  // another pane are handed to that folder's Shell drop target. A right-click without moving still opens
  // the context menu, and the release of a drag does not.
  await e('(localStorage.clear(),true)');
  await navigate(2,1400,900,'ink',1);
  const rightDrag=async(fromExpr,toExpr,{escape=false}={})=>{
   const from=await point(fromExpr),to=await point(toExpr);
   await c('Input.dispatchMouseEvent',{type:'mouseMoved',...from});
   await c('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'right',buttons:2,clickCount:1});
   for(let step=1;step<=8;step++)await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+(to.x-from.x)*step/8,y:from.y+(to.y-from.y)*step/8,button:'right',buttons:2});
   await pause(120);
   const during=await e(`({target:Boolean(document.querySelector('.fe-folder-drop-target,.fe-right-drop-over,.fe-tree-drop-over')),targetText:document.querySelector('.fe-folder-drop-target,.fe-right-drop-over')?.textContent?.slice(0,40)??null,dragging:document.body.classList.contains('fe-right-dragging')})`);
   if(escape)await c('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await c('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'right',buttons:0,clickCount:1});
   if(escape)await c('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await pause(300);
   return during;
  };
  const state=()=>e(`({drops:JSON.parse(JSON.stringify(window.uiQA.rightDrops)),menus:window.uiQA.calls.filter(call=>call.command==='show_shell_context_menu'||call.command==='show_shell_background_menu').length,lists:window.uiQA.calls.filter(call=>call.command==='list_directory').length,highlight:document.querySelectorAll('.fe-folder-drop-target,.fe-right-drop-over,.fe-tree-drop-over').length,dragging:document.body.classList.contains('fe-right-dragging')})`);
  const start=await state();
  // One unselected folder onto a folder row in the other pane.
  let during=await rightDrag(row('folder02',0),row('folder05',1));
  let now=await state();
  results.push({label:'right drag row',during,now});
  assert(during.target&&during.dragging&&during.targetText?.includes('folder05'),'right drag: the folder row under the pointer is highlighted while dragging');
  assert(now.drops.length===1&&JSON.stringify(now.drops[0])===JSON.stringify({sources:['Q:\\QA\\folder02'],destination:'Q:\\QA\\folder05'}),'right drag: the dragged row goes to the folder it was released on');
  assert(now.menus===start.menus&&now.highlight===0&&!now.dragging,'right drag: no context menu after the release, and the highlight is gone');
  // Five selected items (click, then Shift+click) onto the other pane's own folder (a file row is not a folder).
  await click(row('folder03',0));
  await e(`(()=>{const el=(${row('folder07',0)});return true;})()`);
  const p=await point(row('folder07',0));
  await c('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:1,modifiers:8});
  await c('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount:1,modifiers:8});
  await pause(150);
  const listsBefore=(await state()).lists;
  during=await rightDrag(row('folder05',0),row('sample.txt',1));
  await pause(400);
  now=await state();
  results.push({label:'right drag selection',during,now});
  assert(now.drops.length===2&&JSON.stringify(now.drops[1])===JSON.stringify({sources:['folder03','folder04','folder05','folder06','folder07'].map(name=>'Q:\\QA\\'+name),destination:'Q:\\QA'}),'right drag: five selected items go to the folder the other pane shows');
  assert(during.target&&now.lists>listsBefore,'right drag: the pane is highlighted, and the panes list their folder again after the drop');
  // Released over one of the dragged folders: nothing is dropped. Escape cancels a drag.
  await rightDrag(row('folder05',0),row('folder06',0));
  await rightDrag(row('folder05',0),row('folder09',1),{escape:true});
  now=await state();
  assert(now.drops.length===2&&now.menus===start.menus&&!now.dragging&&now.highlight===0,'right drag: a dragged folder cannot take itself, Escape cancels, and neither opens a context menu');
  // A right-click without moving still asks for the Windows context menu.
  const q=await point(row('folder10',0));
  await c('Input.dispatchMouseEvent',{type:'mousePressed',...q,button:'right',buttons:2,clickCount:1});
  await c('Input.dispatchMouseEvent',{type:'mouseReleased',...q,button:'right',buttons:0,clickCount:1});
  await pause(300);
  now=await state();
  assert(now.menus===start.menus+1&&now.drops.length===2,'right drag: a right-click without a drag still opens the context menu');
  await shot('right-drag');
 }catch(error){issues.push({label:'right drag',error:String(error)});await shot('right-drag-failure');}
 try{
  // File icons come from the name: rows of a real list in the details and icons views.
  await c('Emulation.setDeviceMetricsOverride',{width:1400,height:900,deviceScaleFactor:1,mobile:false});
  await c('Page.navigate',{url:`${url}?count=1&theme=ink&zoom=1&nav=tree&devfiles=1`});
  await wait(`document.querySelectorAll('.fe-root').length===1&&Boolean(document.querySelector('.fe-list-row'))`);await pause(200);
  const expected={'App.sln':'solution','App.csproj':'project','Program.cs':'badge','.gitignore':'git','Dockerfile':'container','package-lock.json':'lock','index.d.ts':'badge','README.md':'badge','보고서.hwp':'badge','web.config':'config'};
  // Each name through the folder filter, so the row is rendered whatever the view scrolls to.
  const filterTo=text=>e(`(()=>{const input=${root(0)}.querySelector('input[title^="폴더 내 빠른 필터"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(text)});input.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
  const kinds=async()=>{const out={};for(const name of Object.keys(expected)){await filterTo(name);await wait(`Boolean(${row(name)})`);out[name]=await e(`(()=>{const r=(${row(name)});return r?.querySelector('svg[data-file-kind]')?.dataset.fileKind??null;})()`);}await filterTo('');return out;};
  let got=await kinds();
  results.push({label:'file icons details',got});
  assert(JSON.stringify(got)===JSON.stringify(expected),'file icons: the details view draws each file by its name (solution, project, git, container, lock, settings)');
  const labels=[];
  for(const name of ['Program.cs','index.d.ts','README.md']){await filterTo(name);await wait(`Boolean(${row(name)})`);labels.push(await e(`(${row(name)})?.querySelector('svg[data-file-kind] text')?.textContent??null`));}
  await filterTo('');
  assert(JSON.stringify(labels)===JSON.stringify(['C#','DTS','i']),'file icons: badges by extension, compound ending and name start');
  await click(button('아이콘 보기'));await wait(`Boolean(${root(0)}.querySelector('.fe-icon-cell'))`);await pause(200);
  got=await kinds();
  results.push({label:'file icons icon view',got});
  assert(JSON.stringify(got)===JSON.stringify(expected),'file icons: the icons view draws the same kinds');
  await shot('file-icons-list');
 }catch(error){issues.push({label:'file icons',error:String(error)});await shot('file-icons-failure');}
 if(process.env.EXPLORER_QA_BENCH){
  // Opt-in benchmark: icon zoom steps and a column drag in a folder of 5000 entries.
  const bench={};
  await c('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await c('Page.navigate',{url:`${url}?count=1&theme=ink&zoom=1&nav=tree&entries=5000`});
  await wait(`document.querySelectorAll('.fe-root').length===1&&Boolean(document.querySelector('.fe-list-row'))`);await pause(300);
  const watch=()=>e(`(()=>{window.__gaps=[];let last=performance.now();const tick=now=>{window.__gaps.push(now-last);last=now;if(window.__gaps.length<400)requestAnimationFrame(tick);};requestAnimationFrame(tick);return true;})()`);
  const gaps=()=>e(`(()=>{const g=window.__gaps.slice(1);return {frames:g.length,max:Math.round(Math.max(...g)),over50:g.filter(x=>x>50).length};})()`);
  await click(button('아이콘 보기'));await wait(`Boolean(${root(0)}.querySelector('.fe-icon-cell'))`);await pause(300);
  const p=await point(`${root(0)}.querySelector('.fe-icon-cell')`);
  await watch();
  const zoomSteps=[];
  for(let i=0;i<11;i++){
   const t0=await e('performance.now()');
   await c('Input.dispatchMouseEvent',{type:'mouseWheel',...p,deltaX:0,deltaY:-120,modifiers:2});
   const t1=await e(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(performance.now()))))`);
   zoomSteps.push(Math.round(t1-t0));
  }
  bench.zoom={stepsMs:zoomSteps,cells:await e(`${root(0)}.querySelectorAll('.fe-icon-cell').length`),domNodes:await e(`${root(0)}.querySelectorAll('*').length`),size:await e(`Number(${root(0)}.querySelector('.fe-icon-cell svg')?.getAttribute('width'))`),...(await gaps())};
  await click(button('자세히 보기'));await wait(`Boolean(${root(0)}.querySelector('.fe-list-header'))`);await pause(300);
  const h=await e(`(()=>{const r=${root(0)}.querySelectorAll('.fe-col-resize-handle')[1].getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  await watch();
  const t0=await e('performance.now()');
  await c('Input.dispatchMouseEvent',{type:'mouseMoved',...h});
  await c('Input.dispatchMouseEvent',{type:'mousePressed',...h,button:'left',buttons:1,clickCount:1});
  for(let i=1;i<=60;i++)await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:h.x+i,y:h.y,button:'left',buttons:1});
  await c('Input.dispatchMouseEvent',{type:'mouseReleased',x:h.x+60,y:h.y,button:'left',buttons:0,clickCount:1});
  bench.columnDrag={moves:60,ms:Math.round(await e('performance.now()')-t0),rows:await e(`${root(0)}.querySelectorAll('[data-index]').length`),domNodes:await e(`${root(0)}.querySelectorAll('*').length`),...(await gaps())};
  console.log('EXPLORER BENCH '+JSON.stringify(bench));
 }
 const errors=page.events.filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails.exception?.description||event.params.exceptionDetails.text);
 const dialogs=page.events.filter(event=>event.method==='Page.javascriptDialogOpening').map(event=>event.params.message);
 if(dialogs.length)issues.push({label:'unexpected dialogs',dialogs});
 if(errors.length)issues.push({label:'browser exceptions',errors});
 const result={passed:issues.length===0,results,checks,issues,desktopInput:false,filesystem:'in-memory native boundary; real Grid/FolderPane/FileExplorer'};
 if(output)writeFileSync(join(output,'explorer-layout.json'),JSON.stringify(result,null,2));
 return result;
}
