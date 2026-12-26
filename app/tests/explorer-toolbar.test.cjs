const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture,find}=require('./helpers/hookFixture.cjs');
const breadcrumbFit=require('./helpers/hookFixture.cjs').loadPure('../../../library/file-explorer-lib/src/lib/breadcrumbFit.ts');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const preferences={useExplorerPreferences:()=>({breadcrumbHover:false,showExtensions:true,hiddenSections:[]})};

test('long paths retain a separate edit target and open the complete path for copying or typing',async()=>{
 const f=fixture('../../../library/file-explorer-lib/src/components/AddressBar.tsx',{
  '../lib/explorerPreferences':preferences,'../lib/breadcrumbFit':breadcrumbFit,'../hooks/useFileSystem':{},'../icons':{},
 });
 const path='D:\\'+Array.from({length:20},(_,i)=>`long-folder-${i}`).join('\\');
 const navigations=[];
 let tree=f.render({path,onNavigate:p=>navigations.push(p),onBack(){},onForward(){},onUp(){}});
 const edit=find(tree,n=>n.props?.className==='fe-address-edit-space');
 assert.ok(edit);assert.equal(edit.props['aria-label'],'경로 편집');
 edit.props.onClick();tree=await f.settle();
 const input=find(tree,n=>n.props?.className==='fe-address-input');
 assert.equal(input.props.value,path);
 input.props.onChange({target:{value:'D:\\typed'}});tree=await f.settle();
 find(tree,n=>n.props?.className==='fe-address-input').props.onKeyDown({key:'Enter',nativeEvent:{}});
 assert.deepEqual(navigations,['D:\\typed']);f.unmount();
});

test('a path opened from the address bar hands the keyboard to the file list; a failure or a click elsewhere does not',async()=>{
 const f=fixture('../../../library/file-explorer-lib/src/components/AddressBar.tsx',{
  '../lib/explorerPreferences':preferences,'../lib/breadcrumbFit':breadcrumbFit,'../hooks/useFileSystem':{},'../icons':{},
 },{document:{addEventListener(){},removeEventListener(){}}});
 const doc={activeElement:null},field={ownerDocument:doc,focus(){doc.activeElement=field;},select(){}};
 let exits=0,answer=null,release=null;
 const props={path:'D:\\Work',onNavigate(){},onBack(){},onForward(){},onUp(){},recentPaths:['D:\\Recent'],onExitEdit:()=>exits++,
  onSubmitPath:()=>new Promise(resolve=>{release=()=>resolve(answer);})};
 const input=tree=>find(tree,n=>n.props?.className==='fe-address-input');
 // Opens editing with the address field focused (the harness attaches no refs, so do it here).
 async function edit(value){
  let tree=f.render(props);find(tree,n=>n.props?.className==='fe-address-edit-space').props.onClick();tree=await f.settle();
  input(tree).props.ref.current=field;doc.activeElement=field;
  if(value!==undefined){input(tree).props.onChange({target:{value}});tree=await f.settle();}
  return tree;
 }
 const finish=async(result)=>{answer=result;release();return f.settle();};
 let tree=await edit('D:\\Next');
 input(tree).props.onKeyDown({key:'Enter',nativeEvent:{}});
 assert.equal(exits,0,'nothing moves before the path is confirmed');
 tree=await finish(null);
 assert.equal(exits,1,'Enter on a folder that opened');assert.equal(input(tree),null);
 // A path that can't be opened keeps the typed text and the keyboard in the field.
 tree=await edit('D:\\Missing');input(tree).props.onKeyDown({key:'Enter',nativeEvent:{}});tree=await finish('없는 경로');
 assert.equal(exits,1,'failure');assert.equal(input(tree).props.value,'D:\\Missing');
 assert.equal(find(tree,n=>n.props?.className==='fe-address-error').props.children,'없는 경로');
 // The failure closed the recent list, so one Escape leaves editing and returns to the list as before.
 input(tree).props.onKeyDown({key:'Escape',nativeEvent:{}});tree=await f.settle();
 assert.equal(exits,2,'Escape');assert.equal(input(tree),null);
 // Clicked somewhere else while a slow drive was still being checked: that place keeps the keyboard.
 tree=await edit('D:\\Slow');input(tree).props.onKeyDown({key:'Enter',nativeEvent:{}});
 doc.activeElement={};input(tree).props.onBlur({relatedTarget:null});tree=await f.settle();
 tree=await finish(null);assert.equal(exits,2,'focus moved away during the check');
 // A recent path picked from the list counts as Enter (an empty field lists every recent path).
 tree=await edit('');
 find(tree,n=>n.props?.className==='fe-address-recent-item').props.onClick();tree=await finish(null);
 assert.equal(exits,3,'recent path');assert.equal(input(tree),null);
 // A host that navigates without checking first.
 const direct=[];props.onSubmitPath=undefined;props.onNavigate=p=>direct.push(p);
 tree=await edit('D:\\Direct');input(tree).props.onKeyDown({key:'Enter',nativeEvent:{}});tree=await f.settle();
 assert.deepEqual(direct,['D:\\Direct']);assert.equal(exits,4,'Enter without a check');f.unmount();
});

test('an address check that ends after editing was reopened leaves the new edit alone; Tab to a recent path and an empty Enter hand the keyboard back too',async()=>{
 const f=fixture('../../../library/file-explorer-lib/src/components/AddressBar.tsx',{
  '../lib/explorerPreferences':preferences,'../lib/breadcrumbFit':breadcrumbFit,'../hooks/useFileSystem':{},'../icons':{},
 },{document:{addEventListener(){},removeEventListener(){}}});
 const doc={activeElement:null},field={ownerDocument:doc,focus(){doc.activeElement=field;},select(){}},item={};
 const wrap={contains:node=>node===field||node===item};
 let exits=0;const checks=[];
 const props={path:'D:\\Work',onNavigate(){},onBack(){},onForward(){},onUp(){},recentPaths:['D:\\Recent'],onExitEdit:()=>exits++,
  onSubmitPath:target=>new Promise(resolve=>checks.push({target,resolve}))};
 const input=tree=>find(tree,n=>n.props?.className==='fe-address-input');
 async function edit(value){
  let tree=f.render(props);find(tree,n=>n.props?.className==='fe-address-edit-space').props.onClick();tree=await f.settle();
  input(tree).props.ref.current=field;find(tree,n=>n.props?.className==='fe-address-input-wrap').props.ref.current=wrap;doc.activeElement=field;
  if(value!==undefined){input(tree).props.onChange({target:{value}});tree=await f.settle();}
  return tree;
 }
 // A slow drive: Enter, then Escape twice (recent list, then editing), then another path.
 let tree=await edit('D:\\Slow');input(tree).props.onKeyDown({key:'Enter',nativeEvent:{}});
 for(let i=0;i<2;i++){input(tree).props.onKeyDown({key:'Escape',nativeEvent:{}});tree=await f.settle();}
 assert.equal(input(tree),null);assert.equal(exits,1);
 tree=await edit('D:\\New');input(tree).props.onKeyDown({key:'Enter',nativeEvent:{}});
 assert.deepEqual(checks.map(check=>check.target),['D:\\Slow','D:\\New'],'the new path is checked while the old check still runs');
 checks[0].resolve(null);tree=await f.settle();
 assert.equal(input(tree)?.props.value,'D:\\New','the old answer must not close the new edit');assert.equal(exits,1);
 checks[1].resolve(null);tree=await f.settle();
 assert.equal(input(tree),null);assert.equal(exits,2,'its own answer does');
 // Tab from the field to a recent path keeps editing; Enter on it opens it like a click.
 tree=await edit('');doc.activeElement=item;input(tree).props.onBlur({relatedTarget:item});tree=await f.settle();
 find(tree,n=>n.props?.className==='fe-address-recent-item').props.onClick();
 checks[2].resolve(null);tree=await f.settle();
 assert.equal(input(tree),null);assert.equal(exits,3,'recent path reached with Tab');
 // Enter in an empty field leaves editing like Escape.
 tree=await edit('');input(tree).props.onKeyDown({key:'Enter',nativeEvent:{}});tree=await f.settle();
 assert.equal(input(tree),null);assert.equal(exits,4,'empty Enter');assert.equal(checks.length,3);f.unmount();
});

test('only the latest address check opens its path: an older one that ends later is dropped',async()=>{
 const file=path.resolve(__dirname,'../../library/file-explorer-lib/src/components/FileExplorer.tsx');
 const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let callback;(function visit(node){if(ts.isVariableDeclaration(node)&&node.name.getText(source)==='submitAddress'&&node.initializer&&ts.isCallExpression(node.initializer))callback=node.initializer.arguments[0].getText(source);ts.forEachChild(node,visit);})(source);
 assert.ok(callback,'production address submit must exist');
 const exports={},navigations=[],opened=[],pending=new Map();
 vm.runInNewContext(ts.transpileModule(`exports.submit=${callback};`,{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText,{
  exports,addressSubmitRef:{current:0},navigate:target=>navigations.push(target),isNavigablePath:()=>true,
  dirSignature:target=>new Promise((resolve,reject)=>pending.set(target,{resolve,reject})),isNotFoundError:message=>message.includes('not found'),
  openItem:async target=>{opened.push(target);},josa:word=>word,expandEnvVars:value=>({path:value}),knownEnvVars:async()=>({}),
 });
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 const slow=exports.submit('D:\\Slow');await settle();
 const next=exports.submit('D:\\Next');await settle();
 pending.get('D:\\Next').resolve('sig');assert.equal(await next,null);
 pending.get('D:\\Slow').resolve('sig');await slow;
 assert.deepEqual(navigations,['D:\\Next']);
 // The same for a file opened from the address bar.
 const file1=exports.submit('D:\\a.txt');await settle();
 const later=exports.submit('D:\\Later');await settle();
 pending.get('D:\\Later').resolve('sig');await later;
 pending.get('D:\\a.txt').reject(Error('not found'));await file1;
 assert.deepEqual([navigations,opened],[['D:\\Next','D:\\Later'],[]]);
});

test('navigation row keeps refresh and tree controls wired to the original actions',()=>{
 const calls=[];
 const f=fixture('../../../library/file-explorer-lib/src/components/AddressBar.tsx',{
  '../lib/explorerPreferences':preferences,'../lib/breadcrumbFit':breadcrumbFit,'../hooks/useFileSystem':{},'../icons':{},
 });
 const tree=f.render({path:'D:\\Work',onNavigate(){},canBack:true,canForward:false,canUp:true,treeCollapsed:false,
  onBack:()=>calls.push('back'),onForward(){},onUp:()=>calls.push('up'),onRefresh:()=>calls.push('refresh'),onToggleTree:()=>calls.push('tree')});
 const sidebar=find(tree,n=>n.props?.['aria-label']==='폴더 트리 표시');assert.equal(sidebar.props['aria-pressed'],true);
 sidebar.props.onClick();find(tree,n=>n.props?.title==='뒤로').props.onClick();find(tree,n=>n.props?.title==='상위 폴더').props.onClick();
 find(tree,n=>n.props?.['aria-label']==='새로 고침').props.onClick();assert.deepEqual(calls,['tree','back','up','refresh']);
 assert.equal(find(tree,n=>n.props?.title==='앞으로').props.disabled,true);f.unmount();
});

test('both view controls select the same modes without executing file actions',()=>{
 const modes=[],actions=[];
 const f=fixture('../../../library/file-explorer-lib/src/components/Toolbar.tsx',{'../lib/explorerPreferences':preferences});
 const tree=f.render({hasSelection:false,hasClipboard:false,showHidden:false,viewMode:'tiles',filterText:'',
  onViewModeChange:mode=>modes.push(mode),onNewFolder:()=>actions.push('new'),onDelete:()=>actions.push('delete')});
 const select=find(tree,n=>n.type==='select');assert.equal(select.props.value,'tiles');
 const modesGroup=find(tree,n=>n.props?.['aria-label']==='보기 방식');
 assert.ok(modesGroup,'expanded view controls need their own responsive group');
 assert.ok(modesGroup.props.className.includes('fe-view-expanded'));
 for(const value of ['details','list','tiles','icons'])select.props.onChange({target:{value}});
 find(tree,n=>n.props?.title==='자세히 보기').props.onClick();
 assert.deepEqual(modes,['details','list','tiles','icons','details']);assert.deepEqual(actions,[]);
 // Cut/copy/paste/delete/rename are keyboard and context-menu actions; the toolbar no longer repeats them.
 for(const title of ['잘라내기','복사','붙여넣기','삭제','이름 바꾸기'])assert.equal(find(tree,n=>n.props?.title===title),null,title);
 find(tree,n=>n.props?.title==='새 폴더').props.onClick();assert.deepEqual(actions,['new']);
 assert.ok(find(tree,n=>n.props?.title==='탐색기 표시 설정'));
 // A host with its own settings screen hides the display panel; content given as `leading` opens the row.
 const hosted=f.render({showHidden:false,viewMode:'tiles',filterText:'',showDisplaySettings:false,leading:{type:'leading-marker',props:{}}});
 assert.equal(find(hosted,n=>n.props?.title==='탐색기 표시 설정'),null);
 assert.equal([].concat(hosted.props.children).flat().filter(Boolean)[0].type,'leading-marker');
 assert.equal(find(tree,n=>n.props?.title==='새로 고침 (F5)'),null);f.unmount();
});

test('select navigation and clicks inside SVG buttons do not transfer focus to the panel',()=>{
 const file=path.resolve(__dirname,'../../library/file-explorer-lib/src/components/FileExplorer.tsx');
 const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=['handlePanelKeyDown','handlePanelMouseDown'],functions=[];
 function visit(node){if(ts.isFunctionDeclaration(node)&&names.includes(node.name?.text))functions.push(node.getText(source));ts.forEachChild(node,visit);}visit(source);
 assert.equal(functions.length,2);const exports={};let focused=0,commands=0;
 const code=ts.transpileModule(functions.join('\n')+names.map(name=>`\nexports.${name}=${name};`).join(''),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText;
 vm.runInNewContext(code,{exports,executeCommand(){commands++;},panelRef:{current:{focus(){focused++;}}},document:{activeElement:null}});
 exports.handlePanelKeyDown({target:{tagName:'SELECT'},altKey:true,key:'ArrowUp',preventDefault(){throw Error('native select must keep its keyboard behavior');}});
 for(const tagName of ['SELECT','path']) exports.handlePanelMouseDown({target:{tagName,closest:()=>({})}});
 assert.equal(commands,0);assert.equal(focused,0);
 exports.handlePanelMouseDown({target:{tagName:'DIV',closest:()=>null}});assert.equal(focused,1);
 // A press in a dialog the explorer shows (copy progress, confirmations, properties) leaves the keyboard in the dialog.
 for(const dialog of ['.fe-modal-backdrop','.fe-props-overlay'])
  exports.handlePanelMouseDown({target:{tagName:'DIV',closest:selector=>selector.split(',').map(s=>s.trim()).includes(dialog)?{}:null}});
 assert.equal(focused,1);
});

test('F6, Alt+D and Ctrl+L open the address bar for typing; text inputs and other key combinations do not',()=>{
 const file=path.resolve(__dirname,'../../library/file-explorer-lib/src/components/FileExplorer.tsx');
 const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let handler;function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='handlePanelKeyDown')handler=node.getText(source);ts.forEachChild(node,visit);}visit(source);
 const exports={},commands=[];
 const code=ts.transpileModule(handler+'\nexports.keyDown=handlePanelKeyDown;',{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText;
 vm.runInNewContext(code,{exports,executeCommand:id=>commands.push(id),filterInputRef:{current:null}});
 const press=(key,mods={},tagName='DIV')=>{let prevented=false;commands.length=0;
  exports.keyDown({target:{tagName},key,ctrlKey:false,shiftKey:false,altKey:false,metaKey:false,...mods,preventDefault(){prevented=true;}});
  return {commands:[...commands],prevented};};
 for(const [key,mods] of [['F6',{}],['d',{altKey:true}],['D',{altKey:true}],['l',{ctrlKey:true}]])
  assert.deepEqual(press(key,mods),{commands:['path'],prevented:true},`${JSON.stringify(mods)} ${key}`);
 for(const mods of [{ctrlKey:true},{shiftKey:true},{altKey:true}])
  assert.deepEqual(press('F6',mods),{commands:[],prevented:false},`F6 with ${JSON.stringify(mods)}`);
 // Typing a path or a new name: F6 must not throw the typed text away.
 for(const tagName of ['INPUT','TEXTAREA','SELECT'])assert.deepEqual(press('F6',{},tagName),{commands:[],prevented:false},tagName);
});

test('sidebar dragging converts screen distance to layout distance at 125 percent zoom',()=>{
 const file=path.resolve(__dirname,'../../library/file-explorer-lib/src/components/FileExplorer.tsx');
 const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let handler;function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='onSplitterMouseDown')handler=node.getText(source);ts.forEachChild(node,visit);}visit(source);
 const exports={},listeners=new Map();let width=240;
 const code=ts.transpileModule(handler+'\nexports.drag=onSplitterMouseDown;',{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText;
 vm.runInNewContext(code,{exports,treeWidth:240,isDragging:{current:false},dragStartX:{current:0},dragStartWidth:{current:0},
  panelRef:{current:{offsetWidth:1000,getBoundingClientRect:()=>({width:1250}),querySelector:()=>({offsetWidth:240})}},
  document:{addEventListener:(key,value)=>listeners.set(key,value),removeEventListener:key=>listeners.delete(key)},setTreeWidth:next=>width=next});
 exports.drag({clientX:100,preventDefault(){}});listeners.get('mousemove')({clientX:200});assert.equal(width,320);
 listeners.get('mouseup')();assert.equal(listeners.size,0);
});
