import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

export async function runWorkspaceV2QA(page,url,output) {
  const {command:c,evaluate:e}=page, matrix=[];
  const assert=(value,message)=>{if(!value)throw Error(message);};
  const pause=()=>new Promise(resolve=>setTimeout(resolve,100));
  async function wait(expression){for(let i=0;i<150;i++){if(await e(`Boolean(${expression})`))return;await pause();}throw Error('Timeout: '+expression);}
  async function click(selector){const point=await e(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});const r=el.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()`);await c('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',buttons:1,clickCount:1});await c('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',buttons:0,clickCount:1});await pause();}
  async function key(key,code){await c('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:code});await c('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:code});await pause();}
  async function shot(name){if(output){const png=await c('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});writeFileSync(join(output,name+'.png'),Buffer.from(png.data,'base64'));}}
  for(const theme of ['ink','githublight','classic-light','classic-dark','vscode-light','vscode-dark'])for(const [width,height,zoom,collapsed] of [[1920,1080,1,false],[1920,1080,1.25,false],[1920,1080,1.5,false],[1366,768,1,false],[1366,768,1.25,false],[1280,720,1,true]]) {
    const label=`workspace-v2-${theme}-${width}-${zoom}${collapsed?'-collapsed':''}`;
    await c('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await c('Page.navigate',{url:`${url}?theme=${theme}&zoom=${zoom}&rail=${collapsed?'collapsed':'expanded'}`});
    await c('Page.bringToFront');
    await wait(`document.querySelectorAll('.fe-list-row').length>=4&&document.querySelector('.tab-bar-vertical')`);
    const result=await e(`(()=>{
      const bad=[],shell=document.querySelector('.app-shell'),rail=document.querySelector('.tab-rail-dock')??document.querySelector('.tab-bar'),panes=[...document.querySelectorAll('.pane-cell')];
      const viewport={width:innerWidth,height:innerHeight},bounds=shell.getBoundingClientRect();
      if(Math.abs(bounds.width-innerWidth)>2||Math.abs(bounds.height-innerHeight)>2)bad.push('shell does not fill viewport');
      for(const pane of panes){
        const r=pane.getBoundingClientRect(),list=pane.querySelector('.fe-list-scroll')?.getBoundingClientRect();
        if(r.right>innerWidth+1||r.bottom>innerHeight+1||r.left<0)bad.push('pane outside viewport');
        if(!list||list.height<65||list.width<120)bad.push('file content too small: '+JSON.stringify(list?.toJSON()));
        const status=pane.querySelector('.fe-statusbar')?.getBoundingClientRect();
        if(!status||status.bottom>r.bottom+1)bad.push('status bar clipped');
        for(const el of pane.querySelectorAll('.fe-toolbar button,.fe-toolbar input,.fe-toolbar select,.fe-address-bar > button')){
          const b=el.getBoundingClientRect();if(b.width&&b.height&&(b.left<r.left-1||b.right>r.right+1||b.bottom>r.bottom+1))bad.push('clipped control: '+(el.title||el.ariaLabel));
        }
      }
      const rootStyle=getComputedStyle(shell),explorer=getComputedStyle(document.querySelector('.fe-root'));
      const background=rootStyle.getPropertyValue('--w-content').trim(),nestedBackground=explorer.getPropertyValue('--w-content').trim();
      if(background!==nestedBackground)bad.push('nested theme tokens disagree');
      const expected={"classic-light":"#ffffff","classic-dark":"#202020","vscode-light":"#ffffff","vscode-dark":"#1f1f1f"}[${JSON.stringify(theme)}];
      if(expected&&background!==expected)bad.push('new theme fell back to another palette: '+background);
      const railWidth=rail.getBoundingClientRect().width/Number(getComputedStyle(shell).zoom);
      if(${collapsed}&&railWidth>60)bad.push('collapsed rail too wide');
      if(!${collapsed}&&railWidth<150)bad.push('expanded rail too narrow');
      const header=document.querySelector('.titlebar').getBoundingClientRect();
      for(const el of document.querySelectorAll('.titlebar button')){const b=el.getBoundingClientRect();if(b.width&&(b.left<header.left-1||b.right>header.right+1))bad.push('title control clipped');}
      if(panes.length!==4)bad.push('expected four panes');
      if(workspaceQA.forbidden.length)bad.push('unexpected native action');
      return{bad,viewport,railWidth,background,nestedBackground,panes:panes.map(p=>p.getBoundingClientRect().toJSON())};
    })()`);
    await shot(label);assert(result.bad.length===0,label+': '+JSON.stringify(result.bad));matrix.push({label,...result});
  }
  await c('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
  await c('Page.navigate',{url:url+'?theme=githublight'});await c('Page.bringToFront');
  await wait(`document.querySelectorAll('.fe-list-row').length>=4`);
  await e(`window.beforeCollapse=[...document.querySelectorAll('.pane-cell')];true`);
  await click('[aria-label="탭 영역 접기"]');
  assert(await e(`document.querySelector('.tab-rail-collapsed')&&localStorage.getItem('tiles-explorer:workspaceRailCollapsed')==='1'&&beforeCollapse.every((node,index)=>node===document.querySelectorAll('.pane-cell')[index])`),'Collapsing must preserve pane instances and save preference');
  await new Promise(r=>setTimeout(r,400));await click('.tab-rail-handle');await wait(`document.querySelector('.tab-rail-dock[data-peek]')`);await new Promise(r=>setTimeout(r,250));await click('[aria-label="탭 영역 펼치기"]');
  await click('[data-tab-id="t0"]');await key('ArrowDown',40);
  await wait(`document.querySelector('[data-tab-id="t1"][aria-selected="true"]')`);
  await key('ArrowUp',38);await wait(`document.querySelector('[data-tab-id="t0"][aria-selected="true"]')`);
  // The keyboard is still on the tab that was clicked: F6 goes to the address bar of that tab's explorer.
  assert(await e(`Boolean(document.activeElement?.closest('[role="tab"]'))&&!document.querySelector('.fe-address-input')`),'The clicked tab keeps the keyboard');
  await key('F6',117);
  await wait(`document.activeElement?.matches('.fe-address-input')&&Boolean(document.activeElement.closest('.tab-content[data-active="true"]'))`);
  assert(await e(`(()=>{const input=document.activeElement;return input.value.length>0&&input.selectionStart===0&&input.selectionEnd===input.value.length&&document.querySelectorAll('.fe-address-input').length===1;})()`),'F6 from the tab bar selects the path of one explorer in the shown tab');
  await key('Escape',27);await wait(`!document.querySelector('.fe-address-input')`);
  // Alt+1…4 moves the keyboard to the shown tab's panes, counted left to right, then down.
  const paneOfFocus=`(()=>{const tab=document.querySelector('.tab-content[data-active="true"]');const panes=[...tab.querySelectorAll('.pane-cell')].sort((a,b)=>{const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return Math.abs(x.top-y.top)>2?x.top-y.top:x.left-y.left;});const at=panes.findIndex(p=>p.contains(document.activeElement));return at<0?0:at+1;})()`;
  async function altDigit(n){const p={key:String(n),code:'Digit'+n,windowsVirtualKeyCode:48+n,modifiers:1};await c('Input.dispatchKeyEvent',{type:'rawKeyDown',...p});await c('Input.dispatchKeyEvent',{type:'keyUp',...p});await pause();}
  for(const n of [2,4,3,1]){
    await altDigit(n);
    assert(await e(`${paneOfFocus}===${n}&&document.activeElement.matches('.fe-file-list')`),`Alt+${n} must focus the file list of pane ${n}, got pane `+await e(paneOfFocus));
  }
  await altDigit(5);
  assert(await e(`${paneOfFocus}===1`),'Alt+5 with four panes leaves the focus where it was');
  // F1 opens the help on the app's own shortcuts: key combinations without copy or run buttons.
  await key('F1',112);await wait(`document.querySelector('.help-popup .cm-help-tab-active')`);
  assert(await e(`(()=>{const tab=document.querySelector('.help-popup .cm-help-tab-active');const card=[...document.querySelectorAll('.help-popup .cm-help-card')].find(c=>c.querySelector('.cm-help-cmd')?.textContent==='Alt+1 ~ Alt+9');return tab.textContent.trim()==='앱 단축키'&&tab===document.querySelector('.help-popup .cm-help-tab')&&card&&!card.querySelector('.cm-help-actions');})()`),'F1 help opens on the app shortcuts, listing Alt+1 ~ Alt+9 without buttons');
  await click('.help-popup .cm-help-tab:nth-child(2)');
  assert(await e(`document.querySelector('.help-popup .cm-help-card .cm-help-actions')!==null`),'Terminal commands keep their copy button');
  await key('Escape',27);await wait(`!document.querySelector('.help-popup')`);
  // Command search is hidden for now (COMMAND_PALETTE_ENABLED in App.tsx).
  assert(await e(`!document.querySelector('[aria-label="명령 검색"]')`),'Command search stays hidden');
  await click('.title-settings-btn');await wait(`document.querySelector('.settings-dialog[open]')`);
  assert(await e(`getComputedStyle(document.querySelector('.settings-dialog')).getPropertyValue('--w-content').trim()==='#ffffff'`),'Portalled settings must share new light surface');
  await key('Escape',27);
  await click('.title-settings-btn');await wait(`document.querySelector('.settings-dialog[open]')`);
  await click('#settings-tab-appearance');
  assert(await e(`document.querySelectorAll('.theme-card').length===8`),'All eight themes must be available');
  for(const [id,label,content] of [['classic-light','기본 라이트','#ffffff'],['classic-dark','기본 다크','#202020'],['vscode-light','VS Code Light Modern','#ffffff'],['vscode-dark','VS Code Dark Modern','#1f1f1f']]){
    await e(`[...document.querySelectorAll('.theme-card')].find(button=>button.textContent.trim()===${JSON.stringify(label)}).click();true`);
    await wait(`document.querySelector('.app-shell').dataset.theme===${JSON.stringify(id)}&&document.querySelector('.settings-dialog').dataset.theme===${JSON.stringify(id)}`);
    await wait(`localStorage.getItem('tiles-explorer:theme')===${JSON.stringify(id)}`);
    assert(await e(`[...document.querySelectorAll('.tab-content[data-active="true"] .fe-root')].every(root=>root.dataset.theme===${JSON.stringify(id)}&&getComputedStyle(root).getPropertyValue('--w-content').trim()===${JSON.stringify(content)})`),'Theme must reach every visible explorer');
    assert(await e(`getComputedStyle(document.querySelector('.settings-dialog')).getPropertyValue('--w-content').trim()===${JSON.stringify(content)}`),'Theme must reach portalled settings');
    await shot('workspace-v2-settings-'+id);
  }
  await key('Escape',27);
  assert(await e('workspaceQA.forbidden.length===0'),'Unexpected OS interaction');
  // Dragging inside an explorer: the cursor shows what the explorer would do (onto itself → none, the folder it
  // already lives in → none or with Ctrl a duplicate, another folder on the drive → move, Ctrl → copy). The app-wide "+" fallback must not overwrite it.
  await c('Page.navigate',{url:url+'?theme=githublight'});await c('Page.bringToFront');
  await wait(`document.querySelectorAll('.fe-list-row').length>=4`);
  await e(`window.__dropEffects=[];addEventListener('dragover',event=>__dropEffects.push(event.dataTransfer.dropEffect));true`);
  const rowPoint=name=>e(`(()=>{const row=[...document.querySelector('.tab-content[data-active="true"] .fe-root').querySelectorAll('.fe-list-row')].find(el=>el.textContent.includes(${JSON.stringify(name)}));const r=row.getBoundingClientRect();return{x:r.left+Math.min(60,r.width/2),y:r.top+r.height/2};})()`);
  const titlePoint=await e(`(()=>{const r=document.querySelector('.titlebar .spacer').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  const from=await rowPoint('01_기획'),eventStart=page.events.length,effects={};
  await c('Input.setInterceptDrags',{enabled:true});
  try{
    await c('Input.dispatchMouseEvent',{type:'mouseMoved',...from});
    await c('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',buttons:1,clickCount:1});
    for(let step=1;step<=8;step++)await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+step*4,y:from.y+1,buttons:1,button:'left'});
    let data;
    for(let attempt=0;attempt<50&&!data;attempt++){data=page.events.slice(eventStart).find(event=>event.method==='Input.dragIntercepted')?.params.data;if(!data)await pause();}
    assert(Boolean(data),'explorer drag: the drag starts');
    // Chromium keeps one dragover in flight, so the first move onto a new element can go unanswered: repeat until one is seen.
    const over=async(label,point,modifiers=0)=>{await e('__dropEffects.length=0;true');for(let attempt=0;attempt<10&&!(await e('__dropEffects.length'));attempt++){await c('Input.dispatchDragEvent',{type:'dragOver',...point,data,modifiers});await pause();}effects[label]=await e('__dropEffects.at(-1)??null');};
    await c('Input.dispatchDragEvent',{type:'dragEnter',...from,data});
    const other=await rowPoint('02_디자인');
    // The list header is part of the list but no folder: dropping there means the folder shown, where the item already lives.
    const sameFolder=await e(`(()=>{const r=document.querySelector('.tab-content[data-active="true"] .fe-root .fe-list-header .fe-col-name').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()`);
    await over('itself',from);await over('itself+ctrl',from,2);await over('same folder',sameFolder);await over('same folder+ctrl',sameFolder,2);
    await over('other',other);await over('other+ctrl',other,2);await over('title bar',titlePoint);
    await c('Input.dispatchDragEvent',{type:'dragCancel',...titlePoint,data});
    await c('Input.dispatchMouseEvent',{type:'mouseReleased',...titlePoint,button:'left',buttons:0,clickCount:1});
  }finally{await c('Input.setInterceptDrags',{enabled:false});}
  const expectedEffects={'itself':'none','itself+ctrl':'none','same folder':'none','same folder+ctrl':'copy','other':'move','other+ctrl':'copy','title bar':'copy'};
  assert(JSON.stringify(effects)===JSON.stringify(expectedEffects),'Drag cursor inside the app: '+JSON.stringify(effects));
  assert(await e(`workspaceQA.calls.filter(name=>name==='copy_items'||name==='move_items').length===0`),'A cancelled drag copies and moves nothing');
  // Right-click: an item keeps its selection while its shell menu is up (the list's own
  // empty-area handler used to clear it, so an item menu looked like the background menu);
  // right-clicking inside a multi-selection keeps all of it; empty space clears it.
  const rightClick=async point=>{await c('Input.dispatchMouseEvent',{type:'mouseMoved',...point});await c('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'right',buttons:2,clickCount:1});await c('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'right',buttons:0,clickCount:1});await pause();await pause();};
  const listRoot=`document.querySelector('.tab-content[data-active="true"] .fe-root')`;
  const selectedNames=`[...${listRoot}.querySelectorAll('.fe-list-row.fe-selected')].map(el=>el.querySelector('.fe-col-name').textContent.trim())`;
  await c('Page.navigate',{url:url+'?theme=githublight&rows=4'});await c('Page.bringToFront');
  await wait(`${listRoot}?.querySelectorAll('.fe-list-row').length===4`);
  await e(`workspaceQA.shellMenus=[];true`);
  await rightClick(await rowPoint('03_사진'));
  const itemRightClick={selected:await e(selectedNames),menus:await e('workspaceQA.shellMenus')};
  assert(JSON.stringify(itemRightClick)===JSON.stringify({selected:['03_사진'],menus:[{item:['Q:\\QA\\03_사진']}]}),'Right-clicking an item keeps it selected and opens only its item menu: '+JSON.stringify(itemRightClick));
  const multi=await rowPoint('04_영상');
  await c('Input.dispatchMouseEvent',{type:'mousePressed',...multi,button:'left',buttons:1,clickCount:1,modifiers:2});await c('Input.dispatchMouseEvent',{type:'mouseReleased',...multi,button:'left',buttons:0,clickCount:1,modifiers:2});await pause();
  await e(`workspaceQA.shellMenus=[];true`);
  await rightClick(multi);
  const multiRightClick={selected:await e(selectedNames),menus:await e('workspaceQA.shellMenus')};
  assert(JSON.stringify(multiRightClick)===JSON.stringify({selected:['03_사진','04_영상'],menus:[{item:['Q:\\QA\\03_사진','Q:\\QA\\04_영상']}]}),'Right-clicking inside a multi-selection keeps all of it: '+JSON.stringify(multiRightClick));
  const empty=await e(`(()=>{const list=${listRoot}.querySelector('.fe-list-scroll');const r=list.getBoundingClientRect(),x=r.left+r.width/2;for(let y=r.bottom-4;y>r.top;y-=6){const hit=document.elementFromPoint(x,y);if(hit&&list.contains(hit)&&!hit.closest('.fe-list-row, .fe-list-virtual-row, .fe-tile-card, .fe-icon-cell'))return{x,y};}return null;})()`);
  assert(empty,'The folder list shows some empty space to right-click: '+JSON.stringify(await e(`(()=>{const list=${listRoot}.querySelector('.fe-list-scroll'),r=list.getBoundingClientRect(),rows=[...list.querySelectorAll('.fe-list-row')],last=rows.at(-1)?.getBoundingClientRect();const x=r.left+r.width/2,hit=document.elementFromPoint(x,r.bottom-4);return{list:[r.top,r.bottom,list.scrollHeight,list.clientHeight],rows:rows.length,last:last&&[last.top,last.bottom],hit:hit&&hit.className,inner:window.innerHeight};})()`)));
  await e(`workspaceQA.shellMenus=[];true`);
  await rightClick(empty);
  const emptyRightClick={selected:await e(selectedNames),menus:await e('workspaceQA.shellMenus')};
  assert(JSON.stringify(emptyRightClick)===JSON.stringify({selected:[],menus:[{background:'Q:\\QA'}]}),'Right-clicking empty space clears the selection and opens the folder menu: '+JSON.stringify(emptyRightClick));
  assert(await e('workspaceQA.forbidden.length===0'),'Unexpected OS interaction while right-clicking');
  // Linking a preview: a viewer with no file is taken over without asking; one showing a file still asks.
  await c('Page.navigate',{url:url+'?theme=githublight&viewers=1'});await c('Page.bringToFront');
  await wait(`document.querySelectorAll('.fe-list-row').length>=4&&document.querySelectorAll('.view-pane').length===2&&document.querySelectorAll('.view-empty').length===1&&document.querySelector('.view-filename')?.textContent==='notes.md'`);
  const openPreviewPicker=async()=>{
    await e(`document.querySelector('.fe-root').closest('.pane-cell').querySelector('button[title="패널 메뉴"]').click();true`);
    await wait(`[...document.querySelectorAll('.pane-menu-item')].some(el=>el.textContent.includes('미리보기 연결'))`);
    await e(`[...document.querySelectorAll('.pane-menu-item')].find(el=>el.textContent.includes('미리보기 연결')).click();true`);
    await wait(`document.querySelectorAll('.picker-cell').length===4`);
  };
  const pickCell=index=>e(`document.querySelectorAll('.picker-cell')[${index}].click();true`);
  await openPreviewPicker();
  const cellTexts=await e(`[...document.querySelectorAll('.picker-desc')].map(el=>el.textContent)`);
  assert(cellTexts[1].startsWith('빈 뷰어')&&cellTexts[2].startsWith('기존 뷰어 패널 교체')&&cellTexts[3].startsWith('빈 셀'),'Picker must tell an empty viewer from one with a file: '+JSON.stringify(cellTexts));
  await pickCell(1);
  // With a confirmation the picker would stay open behind it and no link bar would appear.
  await wait(`!document.querySelector('.cell-picker')&&document.querySelector('.preview-linkbar')`);
  assert(await e(`!document.querySelector('.app-confirm')&&document.querySelector('.view-filename')?.textContent==='notes.md'`),'An empty viewer is linked without a confirmation and the other viewer is untouched');
  await openPreviewPicker();await pickCell(2);
  await wait(`document.querySelector('.app-confirm')?.open`);
  assert(await e(`document.querySelector('.app-confirm').textContent.includes('notes.md')`),'Replacing a viewer that shows a file names the file');
  await e(`document.querySelector('.app-confirm button').click();true`);
  await wait(`!document.querySelector('.app-confirm')`);
  assert(await e(`Boolean(document.querySelector('.cell-picker'))&&document.querySelector('.view-filename')?.textContent==='notes.md'&&document.querySelectorAll('.preview-linkbar').length===1`),'Cancelling keeps the file viewer and leaves the picker open');
  // The linked viewer is still empty (nothing selected), so picking it again does not ask either.
  await pickCell(1);
  await wait(`!document.querySelector('.cell-picker')`);
  assert(await e(`!document.querySelector('.app-confirm')&&document.querySelectorAll('.preview-linkbar').length===1&&document.querySelectorAll('.view-pane').length===2`),'An empty linked viewer is re-linked without a confirmation');
  assert(await e('workspaceQA.forbidden.length===0'),'Unexpected OS interaction in the viewer layout');
  return{passed:true,matrix,collapsePreservesPanes:true,keyboardTabs:true,commandSearch:true,portalledTheme:true,newThemeSettings:true,emptyViewerPicker:true,dragEffects:effects,desktopInput:false};
}
