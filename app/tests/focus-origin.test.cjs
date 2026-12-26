// Script focus and the keyboard outline. Chromium draws a focus given from script as keyboard focus (:focus-visible)
// until some mouse focus has happened, and again after any key. A rename started from the tab menu therefore left an
// outline on the file list once the name was confirmed with Enter. A mouse-started action now asks for no outline
// (focusVisible:false); a keyboard-started one (F2, Shift+F10, Tab) is left to the browser and keeps it.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {fixture,find,loadPure}=require('./helpers/hookFixture.cjs');
const {popupStub}=require('./helpers/popupStub.cjs');
const {withoutLib}=require('./helpers/standaloneLib.cjs');
const read=file=>fs.readFileSync(path.join(__dirname,'../..',file),'utf8');

function loadCore(){
 const listeners={},frames=[],exports={};
 const target={isConnected:true,getClientRects:()=>[{}],calls:[],focus(options){this.calls.push(options);}};
 const pane={querySelectorAll:selector=>selector==='.fe-file-list'?[target]:[]};
 const document={body:{},activeElement:null,querySelector:selector=>selector==='dialog[open]'?null:pane};
 document.activeElement=document.body;
 const window={addEventListener:(type,fn)=>(listeners[type]??=[]).push(fn),removeEventListener(){}};
 vm.runInNewContext(ts.transpileModule(read('app/src/components/popupCore.ts'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,
  {exports,window,document,requestAnimationFrame:fn=>frames.push(fn)});
 const press=type=>listeners[type].forEach(fn=>fn({}));
 const flush=()=>frames.splice(0).forEach(fn=>fn());
 return {core:exports,press,flush,target,document};
}

test('a script focus hides the keyboard outline unless a key started it',()=>{
 const {core,press}=loadCore();
 // Before any input (startup) and after a pointer press: no outline.
 assert.equal(core.focusOptions().focusVisible,false);
 press('keydown');assert.equal('focusVisible' in core.focusOptions(),false);assert.equal(core.lastInputOrigin(),'keyboard');
 press('pointerdown');assert.equal(core.focusOptions().focusVisible,false);
 // The action's own origin wins over the latest input (a mouse rename confirmed with Enter).
 assert.equal(core.focusOptions('mouse').focusVisible,false);
 assert.equal('focusVisible' in core.focusOptions('keyboard'),false);
 for(const origin of [undefined,'mouse','keyboard'])assert.equal(core.focusOptions(origin).preventScroll,true);
 assert.equal(core.clickOrigin({detail:0}),'keyboard');assert.equal(core.clickOrigin({detail:1}),'mouse');
});

test('focus handed back to the pane or the opener follows the origin',()=>{
 const {core,press,flush,target}=loadCore();
 press('keydown');
 core.restoreFocusToActivePane('mouse');flush();
 assert.equal(target.calls.at(-1).focusVisible,false,'mouse rename confirmed with Enter: no outline on the list');
 core.restoreFocusToActivePane();flush();
 assert.equal('focusVisible' in target.calls.at(-1),false,'keyboard: the browser decides');
 press('pointerdown');
 core.restoreFocusNow(target);assert.equal(target.calls.at(-1).focusVisible,false,'a menu closed with the mouse');
 core.restoreFocusNow(target,'keyboard');assert.equal('focusVisible' in target.calls.at(-1),false);
});

test('usePopup moves focus into a popup opened with the mouse without the outline',()=>{
 const {core,press}=loadCore();press('pointerdown');
 const calls=[],first={focus:options=>calls.push(options)},root={contains:()=>false,querySelector:()=>first,isConnected:true};
 const f=fixture('../../src/components/usePopup.ts',{'./popupCore':{...core,pushPopup:()=>()=>{}}},
  {document:{activeElement:null,body:{},addEventListener(){},removeEventListener(){}},window:{addEventListener(){},removeEventListener(){}},requestAnimationFrame(){}});
 f.useComponent(p=>f.exports.usePopup(p));
 f.render({onClose(){},ref:{current:root},focus:'.first'});
 assert.equal(calls.length,1);assert.equal(calls[0].focusVisible,false);
 f.unmount();
});

test('a popup opened with the mouse gives focus back without the outline even when closed with a key',()=>{
 for(const [opened,hidden] of [['pointerdown',true],['keydown',false]]){
  const {core,press}=loadCore();press(opened);
  const back=[],frames=[],opener={isConnected:true,getClientRects:()=>[{}],focus:options=>back.push(options)};
  const root={contains:()=>true,querySelector:()=>null,isConnected:true};
  const f=fixture('../../src/components/usePopup.ts',{'./popupCore':{...core,pushPopup:()=>()=>{}}},
   {document:{activeElement:opener,body:{},addEventListener(){},removeEventListener(){}},window:{addEventListener(){},removeEventListener(){}},requestAnimationFrame:fn=>frames.push(fn)});
  f.useComponent(p=>f.exports.usePopup(p));
  f.render({onClose(){},ref:{current:root}});
  press('keydown'); // closed with Esc or Enter
  root.isConnected=false;f.unmount();frames.splice(0).forEach(fn=>fn());
  assert.equal(back.length,1,opened);assert.equal(back[0].focusVisible===false,hidden,opened);
 }
});

function setup(groups=[]){
 const calls=[],restores=[],frames=[];
 const tabs=Array.from({length:3},(_,i)=>({id:`t${i}`,name:`Tab ${i}`,renamed:true,layout:{panes:[]},...(i<2&&groups.length?{groupId:groups[0].id}:{})}));
 const f=fixture('../../src/components/TabBar.tsx',{
  '../state/tabLabel':loadPure('../../src/state/tabLabel.ts'),
  '../types':{SPLIT_KINDS:['1x2','2x2']},'../state/uiprefs':{fixedCoord:value=>value},
  '../state/tabGroupColors':loadPure('../../src/state/tabGroupColors.ts'),
  '../state/tabOrder':loadPure('../../src/state/tabOrder.ts'),
  './popupCore':{restoreFocusToActivePane:origin=>restores.push(origin),clickOrigin:event=>event.detail===0?'keyboard':'mouse',focusOptions:()=>({preventScroll:true})},
  './usePopup':popupStub(),
 },{document:{addEventListener(){},removeEventListener(){}},window:{addEventListener(){},removeEventListener(){},setTimeout(){return 0;},clearTimeout(){}},
  requestAnimationFrame:fn=>frames.push(fn)});
 const callback=name=>(...args)=>calls.push([name,...args]);
 const props={orientation:'horizontal',tabs,groups,activeTabId:'t2',recent:[],onSelect:callback('select'),onAdd(){},onClose(){},onRename:callback('rename'),onRestoreRecent(){},onChangeSplit(){},
  onMove(){},onMoveRoot(){},onMoveGroup(){},onAssignGroup(){},onRenameGroup:callback('rename-group'),onToggleGroup(){},onDissolveGroup(){},onSetGroupColor(){}};
 const item=(tree,id)=>find(tree,n=>n.props?.tab?.id===id);
 const strip=tree=>find(tree,n=>n.props?.role==='tablist');
 const key=(target,extra={})=>({key:'F2',target,altKey:false,ctrlKey:false,shiftKey:false,metaKey:false,prevented:false,preventDefault(){this.prevented=true;},...extra});
 const tabTarget=id=>({matches:selector=>selector==='.tab-item',dataset:{tabId:id},closest:()=>null,parentElement:null});
 return {f,props,calls,restores,frames,item,strip,key,tabTarget};
}

test('F2 on a focused tab renames it; modified F2 and other keys leave it alone',async()=>{
 const s=setup();let tree=s.f.render(s.props);
 let e=s.key(s.tabTarget('t1'),{ctrlKey:true});s.strip(tree).props.onKeyDown(e);tree=await s.f.settle();
 assert.equal(s.item(tree,'t1').props.editing,false);assert.equal(e.prevented,false);
 e=s.key(s.tabTarget('t1'));s.strip(tree).props.onKeyDown(e);tree=await s.f.settle();
 assert.equal(s.item(tree,'t1').props.editing,true);assert.equal(e.prevented,true);
 assert.deepEqual(s.calls.filter(call=>call[0]==='select'),[],'F2 does not switch tabs');
});

test('after an F2 rename focus returns to the tab; after a menu rename with the mouse, to the pane without the outline',async()=>{
 const s=setup();let tree=s.f.render(s.props);
 const focused=[],tab={focus:options=>focused.push(options)};
 find(tree,n=>typeof n.props?.className==='string'&&n.props.className.startsWith('tab-bar ')).props.ref.current={querySelector:selector=>selector==='.tab-item[data-tab-id="t1"]'?tab:null};
 s.strip(tree).props.onKeyDown(s.key(s.tabTarget('t1')));tree=await s.f.settle();
 s.item(tree,'t1').props.onCommitRename('새 이름');tree=await s.f.settle();
 assert.deepEqual(s.calls.at(-1),['rename','t1','새 이름']);
 assert.deepEqual(s.restores,[]);s.frames.splice(0).forEach(fn=>fn());
 assert.equal(focused.length,1,'keyboard: back to the renamed tab');assert.equal(focused[0].preventScroll,true);
 // Right-click → 이름 변경 clicked with the mouse (detail 1), then Enter: the pane gets focus without the outline.
 s.item(tree,'t0').props.onContextMenu({clientX:40,clientY:10,preventDefault(){},stopPropagation(){},currentTarget:null});tree=await s.f.settle();
 find(tree,n=>n.props?.role==='menuitem'&&n.props.children?.toString().includes('이름 변경')).props.onClick({detail:1});tree=await s.f.settle();
 assert.equal(s.item(tree,'t0').props.editing,true);
 s.item(tree,'t0').props.onCancelRename();
 assert.deepEqual(s.restores,['mouse']);
 // The same menu item chosen with Enter (detail 0) is a keyboard rename.
 s.item(tree,'t0').props.onContextMenu({clientX:0,clientY:0,preventDefault(){},stopPropagation(){},currentTarget:{getBoundingClientRect:()=>({left:0,bottom:0})}});tree=await s.f.settle();
 find(tree,n=>n.props?.role==='menuitem'&&n.props.children?.toString().includes('이름 변경')).props.onClick({detail:0});tree=await s.f.settle();
 s.item(tree,'t0').props.onCancelRename();s.frames.splice(0).forEach(fn=>fn());
 assert.deepEqual(s.restores,['mouse','keyboard'],'no t0 element in the fake bar: falls back to the pane, still as keyboard');
});

test('F2 on a group header button renames the group, not on its color swatches; focus returns to the header',async()=>{
 const s=setup([{id:'g1',name:'작업',collapsed:false}]);let tree=s.f.render(s.props);
 const header={dataset:{groupId:'g1'}};
 const button=parent=>({matches:selector=>selector==='button',closest:selector=>selector==='.tab-group-header'?header:null,dataset:{},parentElement:parent});
 const input=()=>find(tree,n=>n.props?.className==='tab-group-name-input');
 let e=s.key(button({}));s.strip(tree).props.onKeyDown(e);tree=await s.f.settle();
 assert.equal(input(),null,'a swatch (not a direct header button) does not start a rename');
 assert.equal(find(tree,n=>n.props?.['data-group-id']==='g1')?.props.className,'tab-group-header');
 e=s.key(button(header));s.strip(tree).props.onKeyDown(e);tree=await s.f.settle();
 assert.ok(input());assert.equal(e.prevented,true);
 const focused=[];
 find(tree,n=>typeof n.props?.className==='string'&&n.props.className.startsWith('tab-bar ')).props.ref.current={querySelector:selector=>selector==='.tab-group-header[data-group-id="g1"] .tab-group-toggle'?{focus:o=>focused.push(o)}:null};
 input().props.onChange({target:{value:'새 그룹'}});tree=await s.f.settle();
 input().props.onKeyDown({key:'Enter',nativeEvent:{isComposing:false},preventDefault(){},stopPropagation(){}});tree=await s.f.settle();
 assert.deepEqual(s.calls.at(-1),['rename-group','g1','새 그룹']);
 s.frames.splice(0).forEach(fn=>fn());assert.equal(focused.length,1);
 assert.deepEqual(s.restores,[],'before this, focus was left on <body> after a group rename');
});

test('the F1 help lists F2 for the tab strip next to the file list F2',()=>{
 const {APP_SHORTCUTS}=loadPure('../../src/state/appShortcuts.ts');
 const entries=APP_SHORTCUTS.groups.flatMap(group=>group.commands.map(command=>[group.title,command.cmd]));
 assert.ok(entries.some(([group,cmd])=>group==='탭·패널'&&cmd.startsWith('F2')));
 assert.ok(entries.some(([group,cmd])=>group==='탐색기'&&cmd==='F2'));
 assert.match(read('app/src/components/TabBar.tsx'),/e\.key === 'F2'/);
 // The tab menu's first item and the group name field: no outline from a mouse-opened menu, no default ring.
 assert.match(read('app/src/components/TabBar.tsx'),/querySelector<HTMLElement>\('button:not\(:disabled\)'\)\?\.focus\(focusOptions\(\)\)/);
 assert.match(read('app/src/App.css'),/\.tab-group-name-input:focus \{ outline: none;/);
});

// Pointer handlers that focus before the browser's own mouse focus (the 662471f case) in the libraries.
test('viewer and panel pointer presses focus without the keyboard outline',()=>{
 const exports={};
 vm.runInNewContext(ts.transpileModule(read('library/document-view/keyboard.ts'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{exports});
 const calls=[],root={focus:options=>calls.push(options)};
 exports.focusDocumentViewer({target:{closest:()=>null},currentTarget:root});
 assert.equal(calls.length,1);assert.equal(calls[0].focusVisible,false);assert.equal(calls[0].preventScroll,true);
 exports.focusDocumentViewer({target:{closest:()=>({})},currentTarget:root});
 assert.equal(calls.length,1,'a control inside keeps its own focus');
 for(const file of ['library/calendar-lib/src/components/CalendarApp.tsx','library/note-lib/src/components/NoteApp.tsx'].filter(file=>!withoutLib(file.split('/')[1])))
  assert.match(read(file),/onPointerDownCapture=\{e => \{[^\n]*rootRef\.current\?\.focus\(\{ preventScroll: true, focusVisible: false \} as FocusOptions\)/,file);
 const dialog=read('library/file-explorer-lib/src/components/Dialog.tsx');
 assert.match(dialog.slice(dialog.indexOf('const onBackdropMouseDown')),/^[^]*?panel\.current\?\.focus\(\{ preventScroll: true, focusVisible: false \} as FocusOptions\)/);
 const list=read('library/file-explorer-lib/src/components/FileList.tsx');
 assert.match(list.slice(list.indexOf('const stableHandleRowClick')),/^[^]*?containerRef\.current\?\.focus\(\{ focusVisible: false \} as FocusOptions\)/);
});

// file-explorer-lib keeps its own copy of the rule (lib/focusOrigin.ts) so it still builds on its own.
const explorerFile=name=>'library/file-explorer-lib/src/'+name;
function explorerOrigin(){
 const listeners={},exports={};
 vm.runInNewContext(ts.transpileModule(read(explorerFile('lib/focusOrigin.ts')),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,
  {exports,window:{addEventListener:(type,fn)=>(listeners[type]??=[]).push(fn)}});
 return {lib:exports,press:type=>listeners[type].forEach(fn=>fn({}))};
}
/** Run one function or hook callback from FileList.tsx with the given surroundings. */
function listPart(pick,globals){
 const source=ts.createSourceFile('FileList.tsx',read(explorerFile('components/FileList.tsx')),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let text;(function visit(node){if(!text&&pick(node,source))text=pick(node,source);ts.forEachChild(node,visit);})(source);
 assert.ok(text);const exports={};
 vm.runInNewContext(ts.transpileModule('exports.run = '+text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{exports,...globals});
 return exports.run;
}
const ref=current=>({current});

test('explorer focus origin: no outline before any input or after a pointer press, the browser decides after a key',()=>{
 const {lib,press}=explorerOrigin();
 assert.equal(lib.lastInputOrigin(),'mouse');assert.equal(lib.focusVisibility('mouse').focusVisible,false);
 press('keydown');assert.equal(lib.lastInputOrigin(),'keyboard');assert.deepEqual({...lib.focusVisibility('keyboard')},{});
 press('pointerdown');assert.equal(lib.lastInputOrigin(),'mouse');
});

test('FileList: a rename started with the mouse hands focus back to the list without the outline, F2 keeps it',()=>{
 const {lib}=explorerOrigin();
 for(const [origin,hidden] of [['mouse',true],['keyboard',false]]){
  const renameOriginRef=ref('keyboard'),calls=[];
  const start=listPart((node,src)=>ts.isFunctionDeclaration(node)&&node.name?.text==='startRename'?node.getText(src).replace(/^function startRename/,'function'):null,
   {renameOriginRef,lastInputOrigin:()=>origin,setSelected(){},setRenamingPath(){},setRenameValue(){},sortedRef:ref([]),scrollIndexIntoView(){},renamingPathRef:ref(null),renameInputRef:ref(null),setTimeout(){}});
  start({path:'C:\\a.txt',name:'a.txt',isDir:false});
  assert.equal(renameOriginRef.current,origin);
  const cancel=listPart((node,src)=>ts.isVariableDeclaration(node)&&node.name.getText(src)==='cancelRename'?node.initializer.arguments[0].getText(src):null,
   {renameOriginRef,focusVisibility:lib.focusVisibility,renameCommittingRef:ref(true),setRenamingPath(){},setTimeout:fn=>fn(),
    containerRef:ref({focus:options=>calls.push(options)})});
  cancel();
  assert.equal(calls.length,1);assert.equal(calls[0].preventScroll,true);assert.equal(calls[0].focusVisible===false,hidden,origin);
 }
});

test('FileList: after a rename, new folder or delete the list focus follows what started it',async()=>{
 const {lib}=explorerOrigin();
 for(const [origin,hidden] of [['mouse',true],['keyboard',false]]){
  // New folder (toolbar button or shell menu vs Ctrl+Shift+N): the later inline rename and list focus inherit it.
  const postFocusOriginRef=ref('keyboard'),pendingRenameOriginRef=ref('keyboard');
  const newFolder=listPart((node,src)=>ts.isFunctionDeclaration(node)&&node.name?.text==='doNewFolder'?node.getText(src).replace(/^async function doNewFolder/,'async function'):null,
   {lastInputOrigin:()=>origin,entries:[],path:'C:\\',createFolder:async()=>'C:\\새 폴더',load:async()=>{},alert(){},
    postDeleteFocusRef:ref(null),postFocusOriginRef,pendingRenameRef:ref(null),pendingRenameOriginRef,Set});
  await newFolder();
  assert.equal(postFocusOriginRef.current,origin);assert.equal(pendingRenameOriginRef.current,origin);
  const calls=[],list={getBoundingClientRect:()=>({width:100}),contains:()=>false,focus:options=>calls.push(options)};
  const effect=listPart((node,src)=>ts.isCallExpression(node)&&node.expression.getText(src)==='useEffect'&&node.arguments[0].getText(src).includes('const target = postDeleteFocusRef.current')?node.arguments[0].getText(src):null,
   {postDeleteFocusRef:ref('C:\\b'),postFocusOriginRef,focusVisibility:lib.focusVisibility,loading:false,sorted:[{path:'C:\\b'}],
    setSelected(){},setLastSelected(){},setSelCursor(){},isListMode:false,isTilesMode:false,isIconMode:false,setTimeout(){},Set,
    containerRef:ref(list),document:{body:{},get activeElement(){return this.body;}}});
  effect();
  assert.equal(calls.length,1);assert.equal(calls[0].focusVisible===false,hidden,origin);
 }
});

test('explorer dialogs opened with the mouse take and return focus without the outline, even closed with a key',()=>{
 const {lib,press}=explorerOrigin();
 for(const [opened,hidden] of [['pointerdown',true],['keydown',false]]){
  press(opened);
  const focused=[],opener={isConnected:true,closest:()=>null,focus:options=>focused.push(['opener',options])};
  const button={focus:options=>focused.push(['button',options])};
  const f=fixture('../../../library/file-explorer-lib/src/components/Dialog.tsx',{'../lib/focusOrigin':lib},{document:{activeElement:opener,addEventListener(){},removeEventListener(){}}});
  f.useComponent(p=>f.exports.useModalFocus(p.panel));
  f.render({panel:{current:{querySelector:selector=>selector==='[data-autofocus]'?button:null,closest:()=>null,contains:()=>true}}});
  press('keydown'); // Enter or Esc closes it
  f.unmount();
  assert.deepEqual(focused.map(([name])=>name),['button','opener'],opened);
  for(const [,options] of focused)assert.equal(options.focusVisible===false,hidden,opened);
 }
});
