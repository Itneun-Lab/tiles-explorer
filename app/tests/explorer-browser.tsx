import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import FileExplorer from '../../library/file-explorer-lib/src/components/FileExplorer';
import type {FileEntry} from '../../library/file-explorer-lib/src/types';
import {updateExplorerPreferences} from '../../library/file-explorer-lib/src/lib/explorerPreferences';
import '../../library/_inkgreen/inkgreen-theme.css';

// No native bridge exists in this host. All IO is an in-memory fixture.
const qa=window as any;
const base='Q:\\QA';
const entry=(name:string,dir=true,parent=base):FileEntry=>({name,path:parent+'\\'+name,isDir:dir,size:dir?0:64,modified:1792627200,extension:dir?null:'txt',isHidden:false});
const entries=Array.from({length:30},(_,i)=>entry(`folder${String(i+1).padStart(2,'0')}`));
const directories=new Map<string,FileEntry[]>([[base,entries],['Q:\\',[entry('QA',true,'Q:')]]]);
entries.forEach(item=>directories.set(item.path,[entry('child.txt',false,item.path)]));
qa.qaPaths=[base,base];qa.qaCalls=[];qa.qaDeviceOpens=[];
// Folder size: each measure waits until the scene answers it (or cancel_folder_size rejects it, like Rust).
qa.qaMeasures=[] as {path:string;requestId:string;resolve:(size:unknown)=>void;reject:(error:unknown)=>void}[];qa.qaCancels=[] as string[];
const callbacks=new Map<number,(event:unknown)=>void>(),listeners=new Map<string,number>();let nextCallback=1;
qa.qaEmit=(event:string,payload:unknown)=>{const id=listeners.get(event);if(id===undefined)return false;callbacks.get(id)?.({event,id,payload});return true;};
qa.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
qa.__TAURI_INTERNALS__={
 transformCallback(callback:(event:unknown)=>void){const id=nextCallback++;callbacks.set(id,callback);return id;},
 unregisterCallback(id:number){callbacks.delete(id);},convertFileSrc:(path:string)=>path,
 async invoke(command:string,args:any={}){
  qa.qaCalls.push(command);
  if(command==='measure_folder')return new Promise((resolve,reject)=>qa.qaMeasures.push({path:args.path,requestId:args.requestId,resolve,reject}));
  if(command==='cancel_folder_size'){qa.qaCancels.push(args.requestId);qa.qaMeasures.find((item:any)=>item.requestId===args.requestId)?.reject('Cancelled');return;}
  if(command==='list_directory'||command==='list_subdirectories'){
   await new Promise(resolve=>setTimeout(resolve,60));
   const data=directories.get(args.path)??[];
   return data.filter(item=>command==='list_directory'||item.isDir).map(item=>({...item}));
  }
  if(command==='get_drives')return qa.qaDrives??[{path:'Q:\\',label:'QA',driveType:'fixed',isCloud:false}];
  if(command==='get_special_folders')return [{name:'문서',path:base,kind:'documents'}];
  if(command==='get_quick_access_folders')return [{name:'문서',path:base,kind:'folder'}];
  if(command==='get_parent_path')return args.path===base?'Q:\\':args.path.startsWith(base+'\\')?base:null;
  if(command==='dir_signature')return 'unchanged';
  if(command==='device_signature')return 'qa-devices';
  if(command==='get_portable_devices')return [{name:'QA 휴대폰',id:String.raw`::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\?\usb#qa`}];
  if(command==='open_portable_device'){qa.qaDeviceOpens.push(args.id);return;}
  if(command==='get_clipboard_files')return {paths:[],cut:false};
  if(command==='set_clipboard_files')return;
  if(command==='find_paste_conflicts'){const names=new Set((directories.get(args.destination)??[]).map(item=>item.name));return args.sources.filter((source:string)=>names.has(source.split('\\').pop()!));}
  if(command==='copy_items'){
   // In-memory copy that returns final destination paths like the Rust command (" (2)" on a name clash).
   const target=directories.get(args.destination)!;
   return args.sources.map((source:string)=>{
    const original=source.split('\\').pop()!;const dot=original.lastIndexOf('.');let name=original;
    for(let n=2;target.some(item=>item.name===name);n++)name=dot>0?`${original.slice(0,dot)} (${n})${original.slice(dot)}`:`${original} (${n})`;
    target.push(entry(name,false,args.destination));return args.destination+'\\'+name;
   });
  }
  if(command==='get_drive_capacity')return {path:'Q:\\',label:'QA',fileSystem:'TEST',totalBytes:1000,freeBytes:900,usedBytes:100};
  if(command==='plugin:event|listen'){listeners.set(args.event,args.handler);return args.handler;}
  if(command==='plugin:event|unlisten'){listeners.delete(args.event);return;}
  if(command==='prewarm_shell'||command==='prewarm_network_path')return;
  throw Error('Native/external action prohibited by browser QA: '+command);
 },
};
document.body.style.cssText='margin:0;background:#18201d';
createRoot(document.getElementById('root')!).render(<StrictMode><div style={{display:'flex',height:420,width:1400}}>{[0,1].map(index=><div key={index} style={{display:'flex',width:700,minHeight:0}}><FileExplorer initialPath={base} theme="ink" onFileOpen={()=>{}} onPathChange={path=>{qa.qaPaths[index]=path;}} /></div>)}</div></StrictMode>);
const pause=(ms=30)=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async(condition:()=>boolean)=>{for(let i=0;i<150;i++){if(condition())return;await pause();}throw Error('Explorer condition timed out: '+condition);};
const root=(index=0)=>document.querySelectorAll<HTMLElement>('.fe-root')[index];
const rows=(index=0)=>[...(root(index)?.querySelectorAll<HTMLElement>('[data-index],[data-idx]')??[])];
const row=(name:string,index=0)=>rows(index).find(item=>item.textContent?.includes(name));
const click=(node:Element|undefined)=>{if(!node)throw Error('Missing click target');(node as HTMLElement).click();};
const key=(node:Element,key:string,options:KeyboardEventInit={})=>node.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options}));
const checks:string[]=[];
qa.explorerRegression=(async()=>{
 qa.explorerChecks=checks;
 const check=(ok:boolean,label:string)=>{if(!ok)throw Error(label);checks.push(label);};
 await until(()=>rows().length>5);
 for(const [mode,title] of [['details','자세히 보기'],['list','목록 보기'],['tiles','타일 보기'],['icons','아이콘 보기']]){
  click(root().querySelector(`button[title="${title}"]`)!);await pause(100);
  const scroller=root().querySelector<HTMLElement>('.fe-list-scroll')!;
  scroller.scrollTop=250;await until(()=>Boolean(row('folder15')));
  row('folder15')!.scrollIntoView({block:'nearest'});click(row('folder15'));await pause();
  const before=scroller.scrollTop;
  row('folder15')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}));
  await until(()=>qa.qaPaths[0]===base+'\\folder15'&&Boolean(row('child.txt')));
  const paints:{selected:boolean;top:number}[]=[];let observing=true;
  const sample=()=>{if(!observing)return;if(qa.qaPaths[0]===base)paints.push({selected:Boolean(row('folder15')?.matches('.fe-selected,.fe-row-sel')),top:root().querySelector('.fe-list-scroll')!.scrollTop});requestAnimationFrame(sample);};
  requestAnimationFrame(sample);
  click(root().querySelector('button[title="뒤로"]')!);
  await until(()=>Boolean(row('folder15')?.matches('.fe-selected,.fe-row-sel')));
  await pause(120);
  observing=false;
  const selected=row('folder15')!,bounds=selected.getBoundingClientRect(),view=root().querySelector('.fe-list-scroll')!.getBoundingClientRect();
  check(bounds.bottom>view.top&&bounds.top<view.bottom,`${mode}: history selects and reveals folder15`);
  check(root().querySelector('.fe-file-list')?.contains(document.activeElement)===true,`${mode}: history restores keyboard focus`);
  check(qa.qaPaths[1]===base,`${mode}: other explorer stays in its directory`);
  checks.push(`${mode}: scroll before=${before}, after=${root().querySelector('.fe-list-scroll')!.scrollTop}`);
  check(Math.abs(root().querySelector('.fe-list-scroll')!.scrollTop-before)<2,`${mode}: history preserves the original scroll position`);
  check(before>0&&paints.length>0&&paints.every(frame=>frame.selected&&Math.abs(frame.top-before)<2),`${mode}: sampled history frames preserve selection and viewport`);
 }
 click(root().querySelector('button[title="자세히 보기"]')!);await pause();
 {
  // A background tab is display:none. Its rows must keep their sizes: measured as 0 they all moved onto the
  // first row, which showed for a frame as overlapping names when the tab came back.
  const host=root().parentElement!,scroller=root().querySelector<HTMLElement>('.fe-list-scroll')!;
  scroller.scrollTop=0;await pause(100);
  const stacked=()=>{const tops=rows().map(item=>Math.round(item.getBoundingClientRect().top));return tops.length<6||new Set(tops).size!==tops.length;};
  const shownRows=rows().length;
  check(!stacked(),'details rows start at distinct positions');
  host.style.display='none';await pause(150);
  const hiddenRows=rows().length;
  host.style.display='flex';
  const frames=[stacked()];
  for(let i=0;i<3;i++){await new Promise(requestAnimationFrame);frames.push(stacked());}
  checks.push(`hidden tab: rows shown=${shownRows}, hidden=${hiddenRows}, stacked frames=${frames.join(',')}`);
  check(hiddenRows===shownRows,'a hidden explorer keeps the same rendered rows');
  check(frames.every(frame=>!frame),'a re-shown explorer never shows its rows stacked on the first row');
 }
 const filter=root().querySelector<HTMLInputElement>('input[title="폴더 내 빠른 필터 (Ctrl+F)"]')!;
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(filter,'folder15');filter.dispatchEvent(new Event('input',{bubbles:true}));
 await until(()=>rows().length===1);check(row('folder15')!==undefined,'filter keeps matching folder');
 check(rows(1).length>1,'filter does not change the second explorer');
 click(root().querySelector('button[title="필터 지우기"]')!);await until(()=>rows().length>5);
 const tree=root().querySelector<HTMLElement>('.fe-tree-node[data-tree-favorite]')!;
 tree.focus();key(tree,'ArrowRight');await pause(100);
 check(document.activeElement?.closest('.fe-tree')!==null,'tree arrow navigation retains tree focus');
 const section=(index:number)=>root(index).querySelector<HTMLElement>('[data-section="favorites"]')!;
 const otherExpanded=section(1).getAttribute('aria-expanded'),ownExpanded=section(0).getAttribute('aria-expanded');
 click(section(0));await pause();
 check(section(0).getAttribute('aria-expanded')!==ownExpanded,'favorites section toggles in its own explorer');
 check(section(1).getAttribute('aria-expanded')===otherExpanded,'favorites section does not expand or collapse the other explorer');
 click(section(0));await pause();
 // A phone (MTP, no path) is listed under 내 PC and handed to Windows Explorer.
 await until(()=>!!root().querySelector('.fe-tree-node[data-tree-device]'));
 const phone=root().querySelector<HTMLElement>('.fe-tree-node[data-tree-device]')!;
 check(phone.textContent?.includes('QA 휴대폰')===true,'connected phone is listed in the tree');
 click(phone);await until(()=>qa.qaDeviceOpens.length===1);
 check(qa.qaDeviceOpens[0].includes('usb#qa'),'clicking the phone opens it through Windows Explorer');
 await until(()=>!!root().querySelector('.fe-tree-notice'));
 check(root().querySelector('.fe-tree-notice')!.textContent!.includes('Windows 탐색기'),'phone open shows an explanatory notice');
 phone.focus();key(phone,'Enter');await until(()=>qa.qaDeviceOpens.length===2);
 key(phone,'ArrowUp');await pause();
 check(document.activeElement!==phone&&document.activeElement?.closest('.fe-tree')!==null,'arrow keys move off the phone node');
 check(!qa.qaCalls.some((command:string)=>['open_item','run_shell','set_clipboard_files','shell_paste_to'].includes(command)),'no OS shell or system clipboard action was requested');
 // Copy a file in a subfolder, go back up (the selection returns to that subfolder), paste: the pasted
 // file, not the folder we came back from, must be selected and hold the keyboard focus.
 const selectedNames=()=>rows().filter(item=>item.className.includes('fe-selected')).map(item=>item.textContent??'');
 click(root().querySelector('button[title="자세히 보기"]')!);await pause(100);
 row('folder01')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}));
 await until(()=>qa.qaPaths[0]===base+'\\folder01'&&Boolean(row('child.txt')));
 click(row('child.txt'));await pause();
 key(row('child.txt')!,'c',{ctrlKey:true});await pause();
 key(row('child.txt')!,'Backspace');
 await until(()=>qa.qaPaths[0]===base&&selectedNames().some(name=>name.includes('folder01')));
 key(document.activeElement!,'v',{ctrlKey:true});
 await until(()=>Boolean(row('child.txt'))&&selectedNames().length===1&&selectedNames()[0].includes('child.txt'));
 check(root().contains(document.activeElement)&&document.activeElement!.closest('.fe-tree')===null,'after copy → go up → paste, the pasted file is selected and the list has focus');
 // Paste again: the clash is renamed "child (2).txt", and that final name is what gets selected.
 key(document.activeElement!,'v',{ctrlKey:true});
 await until(()=>Boolean(document.querySelector('.fe-modal-btn-primary')));
 click(document.querySelector('.fe-modal-btn-primary')!);   // 둘 다 유지 (이름 자동 변경)
 await until(()=>selectedNames().length===1&&selectedNames()[0].includes('child (2).txt'));
 check(root().contains(document.activeElement),'a renamed duplicate is selected by its final name and keeps the focus');
 // A selected row hidden by the quick filter is not counted or offered to copy/cut; it is selected again
 // when the filter is cleared.
 const status=()=>root().querySelector('.fe-statusbar')!.textContent??'';
 const selectable=()=>root().dataset.hasSelection==='true';
 check(status().includes('1개 항목 선택됨')&&selectable(),'a visible selection is counted and can be copied');
 const setFilter=(text:string)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(filter,text);filter.dispatchEvent(new Event('input',{bubbles:true}));};
 setFilter('folder15');await until(()=>rows().length===1);await pause(60);
 check(!status().includes('선택됨')&&status().includes('1개 항목')&&!selectable(),'a selection hidden by the filter is not counted and cannot be copied');
 setFilter('');await until(()=>rows().length>5);await pause(60);
 // (The selected file sits below the virtualized viewport here, so the status bar and toolbar are the evidence.)
 check(status().includes('1개 항목 선택됨')&&selectable(),'clearing the filter shows the selection again');
 check(['잘라내기','복사','붙여넣기','삭제','이름 바꾸기'].every(title=>!root().querySelector(`.fe-toolbar button[title="${title}"]`)),'the toolbar has no cut/copy/paste/delete/rename buttons');
 // Compact navigation: no tree; up to four location buttons (내 PC + favorites) open the toolbar row.
 const pane=(index:number)=>root(index).parentElement as HTMLElement;
 const need=(name:string)=>{const item=row(name);if(!item)throw Error(`Missing row "${name}" in [${rows().map(node=>node.textContent).join(' | ')}]`);return item;};
 const chips=(index=0)=>[...root(index).querySelectorAll<HTMLElement>('.fe-quick-chip')];
 const shown=(index=0)=>chips(index).filter(chip=>!chip.dataset.overflow);
 const chip=(name:string,index=0)=>chips(index).find(item=>item.textContent===name);
 const listWidthBefore=root().querySelector<HTMLElement>('.fe-list-panel')!.offsetWidth;
 const toolbarHeightBefore=root().querySelector<HTMLElement>('.fe-toolbar')!.offsetHeight;
 // 문서 + nine pinned folders + a pinned drive: eleven locations with 내 PC (the drive is left to 내 PC).
 updateExplorerPreferences({pinned:[{path:'Q:\\',name:'QA 드라이브'},...Array.from({length:9},(_,i)=>({path:`${base}\\folder0${i+1}`,name:`작업 폴더 ${i+1}`}))]});
 // The copy progress dialog of the scene above stays for its minimum display time and owns Escape until it closes.
 await until(()=>!document.querySelector('.fe-modal-backdrop'));
 click(root().querySelector('button[title="탐색기 표시 설정"]')!);
 await until(()=>Boolean(document.querySelector('[role="switch"][aria-label="컴팩트 배치"]')));
 click(document.querySelector('[role="switch"][aria-label="컴팩트 배치"]')!);
 await until(()=>document.querySelectorAll('.fe-quickbar').length===2);
 key(document.activeElement!,'Escape');
 await until(()=>!document.querySelector('.fe-settings-panel'));
 check(document.querySelectorAll('.fe-tree-panel, .fe-splitter').length===0&&!root().querySelector('button[title="폴더 트리 접기/펼치기"]'),'compact navigation removes the tree, its splitter and its toggle in every explorer');
 check(root().querySelector<HTMLElement>('.fe-list-panel')!.offsetWidth>listWidthBefore+200&&root().querySelector<HTMLElement>('.fe-list-panel')!.offsetWidth===root().clientWidth,'the file list takes the full pane width');
 await until(()=>chips().length===4&&Boolean(root().querySelector('.fe-quick-more')));await pause(120);
 check(chips().map(item=>item.textContent).join('|')==='내 PC|문서|작업 폴더 1|작업 폴더 2','the row holds four locations: 내 PC, then the first favorites in tree order (no pinned drive)');
 const bar=()=>root().querySelector<HTMLElement>('.fe-quickbar')!;
 check(bar().parentElement!.matches('.fe-toolbar')&&bar().parentElement!.firstElementChild===bar()&&root().querySelector<HTMLElement>('.fe-toolbar')!.offsetHeight<=toolbarHeightBefore,'the location buttons open the toolbar row and add no row of their own');
 const more=()=>root().querySelector<HTMLElement>('.fe-quick-more')!;
 const hiddenCount=11-shown().length;
 check(shown().length>=3&&shown().every(item=>item.getBoundingClientRect().right<=more().getBoundingClientRect().left+0.5)&&more().getBoundingClientRect().right<=bar().getBoundingClientRect().right+0.5,'the shown locations and the more button do not overlap');
 check(root().scrollWidth===root().clientWidth&&[...root().querySelectorAll<HTMLElement>('.fe-toolbar > *')].every(item=>item.getBoundingClientRect().right<=root().getBoundingClientRect().right+0.5),'the toolbar row stays inside the pane');
 click(chip('작업 폴더 1'));
 await until(()=>qa.qaPaths[0]===base+'\\folder01'&&Boolean(row('child.txt')));
 check(chip('작업 폴더 1')!.matches('.fe-selected[aria-current="location"]')&&root().querySelector('.fe-file-list')!.contains(document.activeElement),'a location button opens its folder, is marked current and hands the keyboard to the list');
 check(qa.qaPaths[1]===base,'the other explorer stays where it was');
 // 내 PC → drive → folder: drilling down happens in the list.
 // Three drives whose names sort differently from their letters, given out of order.
 qa.qaDrives=[{path:'Z:\\',label:'Archive',driveType:'fixed',isCloud:false},{path:'Q:\\',label:'QA',driveType:'fixed',isCloud:false},{path:'G:\\',label:'Google Drive',driveType:'fixed',isCloud:false}];
 click(chip('내 PC'));
 await until(()=>qa.qaPaths[0]===''&&Boolean(row('(Q:)')));
 check(chip('내 PC')!.matches('.fe-selected'),'내 PC shows the drive list and is marked current');
 const driveNames=()=>[...root().querySelectorAll('.fe-file-name')].map(item=>item.textContent);
 await until(()=>driveNames().length===3);
 check(driveNames().join('|')==='Google Drive (G:)|QA (Q:)|Archive (Z:)',`내 PC lists the drives only (no 문서 row), in drive-letter order: ${driveNames().join('|')}`);
 qa.qaDrives=undefined;
 need('(Q:)').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}));
 // (The drive row "QA (Q:)" stays on screen until the new listing arrives — wait for the folder row itself.)
 await until(()=>qa.qaPaths[0]==='Q:\\'&&!row('(Q:)')&&Boolean(row('QA')));await pause(60);
 check(!chips().some(item=>item.matches('.fe-selected'))&&!more().matches('.fe-selected'),'a drive opened from 내 PC has no button of its own');
 need('QA').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}));
 await until(()=>qa.qaPaths[0]===base&&rows().length>5);
 check(chip('문서')!.matches('.fe-selected')&&!chip('내 PC')!.matches('.fe-selected'),'drilling down from 내 PC reaches the folder; the matching favorite becomes current');
 click(more());
 const menu=()=>document.querySelector<HTMLElement>('.fe-quick-menu');
 await until(()=>Boolean(menu()?.matches(':popover-open')));
 const items=[...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
 const menuBox=menu()!.getBoundingClientRect();
 check(items.length===hiddenCount&&items[items.length-1].textContent==='작업 폴더 9'&&!items.some(item=>item.textContent==='QA 드라이브')&&menuBox.left>=0&&menuBox.right<=window.innerWidth&&menuBox.bottom<=window.innerHeight,'the more menu lists the remaining favorites (no drive) inside the window');
 check(document.activeElement===items[0]&&!more().title,'the menu takes the focus and its button shows no tooltip over it');
 key(items[0],'ArrowUp');check(document.activeElement===items[items.length-1],'arrow keys move through the menu');
 click(items[items.length-1]);
 await until(()=>qa.qaPaths[0]===base+'\\folder09'&&!menu());
 check(more().matches('.fe-selected'),'a location chosen from the menu navigates, closes the menu and marks the more button');
 click(more());await until(()=>Boolean(menu()?.matches(':popover-open')));await pause(60);
 key(document.activeElement!,'Escape');await until(()=>!menu());
 check(document.activeElement===more()&&qa.qaPaths[0]===base+'\\folder09','Escape closes only the menu and returns the focus to its button');
 // A wide pane still shows four: the row does not stretch, and the more button stays next to the last one.
 pane(0).style.width='1250px';pane(1).style.width='150px';
 await until(()=>shown().length===4);await pause(120);
 const lastChip=shown()[3].getBoundingClientRect();
 check(chips().length===4&&more().getBoundingClientRect().left-lastChip.right<12&&bar().getBoundingClientRect().width<lastChip.right-bar().getBoundingClientRect().left+40,'a wide pane keeps four locations with the more button right after them');
 check(root(1).querySelector('.fe-quick-more')!==null&&shown(1).length<=1,'a very narrow pane keeps the menu for every location');
 pane(0).style.width='700px';pane(1).style.width='700px';
 await until(()=>shown(1).length>=3);
 // With four locations or fewer there is no menu at all.
 updateExplorerPreferences({pinned:[{path:`${base}\\folder01`,name:'작업 폴더 1'}]});
 await until(()=>chips().length===3&&!root().querySelector('.fe-quick-more'));
 check(shown().length===3,'three locations fit without a more button');
 updateExplorerPreferences({navigation:'tree',pinned:[]});
 await until(()=>document.querySelectorAll('.fe-tree-panel').length===2&&document.querySelectorAll('.fe-quickbar').length===0);
 check(Boolean(root().querySelector('button[title="폴더 트리 접기/펼치기"]')),'switching back restores the tree and its toggle');
 // Alt+Enter on a folder: the size is measured with live totals; closing the dialog cancels it.
 {
  const props=()=>document.querySelector<HTMLElement>('.fe-props-panel');
  const propsText=()=>props()?.textContent??'';
  const folder=row('folder05',1)!;
  click(folder);await pause();
  key(folder,'Enter',{altKey:true});
  await until(()=>propsText().includes('계산 중')&&qa.qaMeasures.length===1);
  const first=qa.qaMeasures[0];
  check(first.path===base+'\\folder05'&&propsText().includes('내용'),'Alt+Enter on a folder starts measuring it once (StrictMode included) and shows 계산 중');
  await until(()=>qa.qaEmit(`folder-size:progress:${first.requestId}`,{bytes:1536,files:3,folders:1,unreadable:0})&&propsText().includes('1.5 KB'));
  check(propsText().includes('파일 3개, 폴더 1개')&&propsText().includes('계산 중')&&!propsText().includes('1,536 바이트'),'the totals so far show while it measures (short size only)');
  const cell=props()!.querySelector('.fe-props-size')!,gap=cell.querySelector('.fe-props-measuring')!.getBoundingClientRect().left-cell.firstElementChild!.getBoundingClientRect().right;
  check(gap>=4,`계산 중 stands apart from the size so far (${gap}px)`);
  // Big totals stay on one line, so the centred dialog does not jump while it counts.
  const oneLine=()=>{const rows=[...props()!.querySelectorAll<HTMLElement>('.fe-props-table tr')],height=rows[0].getBoundingClientRect().height;return rows.slice(2,4).every(item=>Math.abs(item.getBoundingClientRect().height-height)<1);};
  qa.qaEmit(`folder-size:progress:${first.requestId}`,{bytes:987654321098,files:1234567,folders:123456,unreadable:0});
  await until(()=>propsText().includes('919.82 GB'));
  check(oneLine(),'919.82 GB 계산 중… and 파일 1,234,567개, 폴더 123,456개 each fit on one line');
  key(document.activeElement!,'Escape');
  await until(()=>!props());
  check(qa.qaCancels.length===1&&qa.qaCancels[0]===first.requestId,'closing the dialog mid-measure cancels that measurement');
  check(Boolean(document.activeElement?.closest('.fe-file-list'))&&rows(1).find(item=>item.textContent?.includes('folder05'))?.className.includes('fe-selected')===true,'the list keeps the focus and the selection');
  key(row('folder05',1)!,'Enter',{altKey:true});
  await until(()=>qa.qaMeasures.length===2&&Boolean(props()));
  const second=qa.qaMeasures[1];
  check(second.requestId!==first.requestId,'reopening measures again under a new id');
  second.resolve({bytes:5242880,files:1200,folders:34,unreadable:2});
  await until(()=>propsText().includes('5.0 MB (5,242,880 바이트)')&&!propsText().includes('계산 중'));
  check(propsText().includes('파일 1,200개, 폴더 34개')&&propsText().includes('읽지 못한 항목 2개는 빼고 셌습니다'),'the result shows the totals and what could not be read');
  click(props()!.querySelector('.fe-props-btn')!);
  await until(()=>!props());
  check(qa.qaCancels.length===1,'closing after the result cancels nothing');
 }
 // Delete / Shift+Delete confirmations: ←/→ move between 취소 and the delete button, wrapping, and the
 // arrows never reach the list under the dialog. Only cancel paths here: no delete command is mocked.
 {
  const dialog=()=>document.querySelector<HTMLElement>('.fe-confirm');
  const focusedLabel=()=>document.activeElement?.closest('.fe-modal-actions')?document.activeElement.textContent:null;
  const selected=()=>rows(1).filter(item=>item.className.includes('fe-selected')).map(item=>item.textContent);
  const folder=row('folder05',1)!;
  click(folder);await pause();
  const before=selected();
  key(folder,'Delete');
  await until(()=>focusedLabel()==='휴지통으로 이동');
  key(document.activeElement!,'ArrowLeft');
  check(focusedLabel()==='취소','Delete: ← moves from 휴지통으로 이동 to 취소');
  key(document.activeElement!,'ArrowLeft');
  check(focusedLabel()==='휴지통으로 이동','← wraps back to 휴지통으로 이동');
  key(document.activeElement!,'ArrowRight');
  check(focusedLabel()==='취소','→ wraps to 취소');
  key(document.activeElement!,'Escape');
  await until(()=>!dialog());
  key(row('folder05',1)!,'Delete',{shiftKey:true});
  await until(()=>focusedLabel()==='취소'&&dialog()?.textContent?.includes('영구 삭제')===true);
  key(document.activeElement!,'ArrowRight');
  check(focusedLabel()==='영구 삭제','Shift+Delete starts on 취소 and → moves to 영구 삭제');
  key(document.activeElement!,'ArrowDown');
  check(focusedLabel()==='취소','↓ wraps to 취소 as well');
  key(document.activeElement!,'ArrowRight',{shiftKey:true});
  check(focusedLabel()==='취소','Shift+→ does not move between the buttons');
  // A click on the dialog text leaves the focus on the window itself; ← then takes the last button.
  dialog()!.focus();key(dialog()!,'ArrowLeft');
  check(focusedLabel()==='영구 삭제','from the window itself ← takes the last button');
  key(document.activeElement!,'Escape');
  await until(()=>!dialog());
  check(JSON.stringify(selected())===JSON.stringify(before)&&Boolean(document.activeElement?.closest('.fe-file-list')),'the arrows never moved the list selection, and the list has the focus back');
  check(!qa.qaCalls.some((command:string)=>['recycle_items','delete_items'].includes(command)),'no delete command was requested');
 }
 return {passed:true,checks};
// A bare DOM error says nothing about where the scenario stopped: name the last check that passed.
})().catch(error=>{throw Error(`${error?.message??error} (after: ${checks[checks.length-1]??'start'})`);});
