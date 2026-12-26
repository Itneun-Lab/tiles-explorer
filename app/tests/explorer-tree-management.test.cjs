const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
const {fixture,find}=require('./helpers/hookFixture.cjs');
function load(file,imports={},globals={}){
 const exports={};const source=fs.readFileSync(path.resolve(__dirname,file),'utf8');
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{exports,require:name=>imports[name],...globals});return exports;
}
const paths=load('../../library/file-domain/path.ts');
function store(raw={}){
 const storage=new Map([['tiles-explorer:explorerPreferences',JSON.stringify(raw)]]);
 const preferences=load('../../library/file-explorer-lib/src/lib/explorerPreferences.ts',{
  react:{useSyncExternalStore:(_,get)=>get()},'../../../file-domain/path':paths,
 },{localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)}});
 return {preferences,storage};
}
test('removing built-in and custom favorites changes shortcuts only, and defaults can be restored',()=>{
 const {preferences:p,storage}=store({pinned:[{path:'D:\\Work',name:'Work'}]});
 p.removeFavoriteFolder('C:\\Users\\QA\\Desktop');
 assert.equal(p.getExplorerPreferences().pinned.length,1);
 assert.deepEqual([...p.getExplorerPreferences().hiddenFavorites],[paths.normalizeWindowsPath('C:\\Users\\QA\\Desktop')]);
 p.removeFavoriteFolder('d:/work');assert.equal(p.getExplorerPreferences().pinned.length,0);
 p.restoreDefaultFavorites();assert.equal(p.getExplorerPreferences().hiddenFavorites.length,0);
 assert.equal(p.getExplorerPreferences().pinned.length,0,'restoring defaults does not resurrect removed custom folders');
 assert.ok(storage.get('tiles-explorer:explorerPreferences'));
});
test('re-adding a removed favorite unhides its section without sharing expansion and deduplicates paths',()=>{
 const {preferences:p}=store({hiddenSections:['favorites','cloud'],collapsedSections:['favorites']});
 p.removeFavoriteFolder('D:\\Work');p.pinFolder('D:\\Work');p.pinFolder('d:/work');
 const state=p.getExplorerPreferences();assert.equal(state.pinned.length,1);assert.equal(state.hiddenFavorites.length,0);
 assert.deepEqual([...state.hiddenSections],['cloud']);assert.deepEqual([...state.collapsedSections],['favorites']);
});
test('hidden favorites are validated, normalized, persisted and loaded on restart',()=>{
 const {preferences:p,storage}=store({hiddenFavorites:['D:\\Desktop','d:/desktop','relative','https://bad',null]});
 assert.deepEqual([...p.getExplorerPreferences().hiddenFavorites],['d:\\desktop']);
 p.removeFavoriteFolder('D:\\Downloads');
 const again=store(JSON.parse(storage.get('tiles-explorer:explorerPreferences'))).preferences;
 assert.equal(again.getExplorerPreferences().hiddenFavorites.length,2);
 const before=again.getExplorerPreferences();again.pinFolder('../bad');again.removeFavoriteFolder('../bad');assert.equal(again.getExplorerPreferences(),before);
});

function treeHost(initial={},shared,quickAccess=null,devices=[],opened=[]){
 const p=shared ?? store(initial).preferences;const navigations=[];
 const folders=[{name:'바탕화면',path:'D:\\Desktop',kind:'desktop'},{name:'다운로드',path:'D:\\Downloads',kind:'downloads'}];
 const changes={subscribeRenames:()=>()=>{},subscribeDirectoryListings:()=>()=>{},renamedPath:path=>path};
 const h=fixture('../../../library/file-explorer-lib/src/components/FileTree.tsx',{
  '../../../file-domain/path':paths,'../lib/treeReveal':{isFavoriteTreePath:()=>true},
  '../lib/directoryChanges':changes,'../lib/fileDrop':{},'../lib/explorerPreferences':p,
  '../lib/favoriteFolders':load('../../library/file-explorer-lib/src/lib/favoriteFolders.ts',{'../../../file-domain/path':paths}),
  '../lib/driveKind':{driveIconKind:drive=>drive.kind ?? 'local',driveDisplayName:drive=>drive.label},'../icons':{},
  '../lib/fileName':{validateFileName:()=>null},
  '../hooks/useFileSystem':{getDrives:async()=>[{path:'D:\\',label:'Disk',kind:'local'},{path:'G:\\',label:'Cloud',kind:'google-drive'},{path:'Z:\\',label:'Share',kind:'network'}],getSpecialFolders:async()=>folders,getQuickAccessFolders:async()=>quickAccess,QUICK_ACCESS_CHANGED:'qa',listSubdirectories:async()=>[],
   getPortableDevices:async()=>devices,deviceSignature:async()=>'sig',openPortableDevice:async id=>{opened.push(id);}},
 },{window:{addEventListener(){},removeEventListener(){},setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){}}});
 h.render({currentPath:'D:\\Work',onNavigate:path=>navigations.push(path)});
 return {h,p,navigations};
}
test('favorites mirror Windows Quick Access pins, keeping known-folder icons and app-only pins',async()=>{
 const {h,p}=treeHost({},undefined,[{name:'Proj',path:'E:\\Proj',kind:'folder'},{name:'바탕 화면',path:'D:\\Desktop',kind:'folder'}]);
 p.pinFolder('F:\\Extra');
 const tree=await h.settle();
 const rows=[];(function walk(n){if(!n||typeof n!=='object')return;if(Array.isArray(n)){n.forEach(walk);return;}if(n.props?.['data-tree-favorite'])rows.push(n.props['data-tree-path']);walk(n.props?.children);})(tree);
 // Quick Access order, built-in Downloads (not pinned in Windows) dropped, app-only pin appended.
 assert.deepEqual(rows,['E:\\Proj','D:\\Desktop','F:\\Extra']);
 h.unmount();
});
test('a connected phone is listed under 내 PC and opened through Windows Explorer, not navigated to',async()=>{
 const opened=[];const {h,navigations}=treeHost({},undefined,null,[{name:'Galaxy',id:'usb#phone'}],opened);
 let tree=await h.settle();
 const phone=find(tree,n=>n.props?.['data-tree-device']==='Galaxy');
 assert.ok(phone,'phone row rendered');
 phone.props.onClick({currentTarget:{focus(){}}});
 tree=await h.settle();
 assert.deepEqual(opened,['usb#phone']);assert.deepEqual(navigations,[]);
 assert.match(String(find(tree,n=>n.props?.className==='fe-tree-notice')?.props.children),/Windows 탐색기/);
 h.unmount();
});
test('section expansion belongs to each tree, even when favorites and preferences are shared',async()=>{
 const a=treeHost(),b=treeHost({},a.p);await a.h.settle();await b.h.settle();
 const header=(tree,section='favorites')=>find(tree,n=>n.props?.['data-section']===section);
 for(const section of ['favorites','drives','cloud','network']){
  header(a.h.render(),section).props.onClick();
  assert.equal(header(a.h.render(),section).props['aria-expanded'],false);
  assert.equal(header(b.h.render(),section).props['aria-expanded'],true);
 }
 a.p.pinFolder('D:\\Shared');
 assert.equal(header(a.h.render()).props['aria-expanded'],false);
 assert.equal(header(b.h.render()).props['aria-expanded'],true);
 a.h.unmount();b.h.unmount();
});
function toolbarHost(p){
 const h=fixture('../../../library/file-explorer-lib/src/components/Toolbar.tsx',{
  '../lib/explorerPreferences':p,
 },{document:{addEventListener(){},removeEventListener(){}},window:{addEventListener(){},removeEventListener(){}}});
 const props={hasSelection:false,hasClipboard:false,showHidden:false,viewMode:'details',filterText:'',treeCollapsed:true};
 let tree=h.render(props);
 find(tree,n=>n.props?.title==='탐색기 표시 설정').props.onClick();
 h.render();return h;
}

test('toolbar settings keep recovery reachable even with every section hidden',async()=>{
 const {h,p}=treeHost({hiddenSections:['favorites','drives','cloud','network']});
 let tree=await h.settle();assert.equal(find(tree,n=>n.props?.className==='fe-tree-manage'),null);
 const toolbar=toolbarHost(p);tree=toolbar.render();
 assert.ok(find(tree,n=>n.props?.['aria-label']==='탐색기 설정'));
 find(tree,n=>n.type==='button'&&n.props.children==='모든 섹션 표시').props.onClick();
 tree=h.render();assert.equal(p.getExplorerPreferences().hiddenSections.length,0);
 assert.ok(find(tree,n=>n.props?.['data-section']==='favorites'));
 const checkbox=find(toolbar.render(),n=>n.type==='input'&&n.props.checked===true);
 checkbox.props.onChange();assert.equal(p.getExplorerPreferences().hiddenSections.length,1);
});

test('built-in favorite removal does not navigate and restore makes it visible again',async()=>{
 const {h,p,navigations}=treeHost();let tree=await h.settle();
 const remove=find(tree,n=>n.props?.['aria-label']==='바탕화면 즐겨찾기에서 제거');assert.ok(remove);
 remove.props.onClick({stopPropagation(){}});tree=h.render();
 assert.equal(find(tree,n=>n.props?.['data-tree-path']==='D:\\Desktop'),null);
 assert.equal(navigations.length,0);assert.equal(p.getExplorerPreferences().hiddenFavorites.length,1);
 find(toolbarHost(p).render(),n=>n.type==='button'&&n.props.children==='기본 즐겨찾기 복원').props.onClick();tree=h.render();
 assert.ok(find(tree,n=>n.props?.['data-tree-path']==='D:\\Desktop'));
 assert.equal(find(tree,n=>n.props?.title==='현재 열려 있는 폴더를 즐겨찾기에 추가'),null);
});
test('section headers expose explicit expanded state and respond to left/right arrows',async()=>{
 const {h,p}=treeHost();let tree=await h.settle();
 let header=find(tree,n=>n.props?.['data-section']==='favorites');assert.equal(header.props['aria-expanded'],true);
 header.props.onKeyDown({key:'ArrowLeft',preventDefault(){},stopPropagation(){}});tree=h.render();
 header=find(tree,n=>n.props?.['data-section']==='favorites');assert.equal(header.props['aria-expanded'],false);
 header.props.onKeyDown({key:'ArrowRight',preventDefault(){},stopPropagation(){}});h.render();
 assert.equal(p.getExplorerPreferences().collapsedSections.length,0);
});


test('extension visibility defaults on, toggles in toolbar and persists across restarts',()=>{
 const {preferences:p,storage}=store();assert.equal(p.getExplorerPreferences().showExtensions,true);
 const h=toolbarHost(p);let tree=h.render();
 let toggle=find(tree,n=>n.props?.['aria-label']==='파일 확장자 표시');
 assert.equal(toggle.props['aria-checked'],true);toggle.props.onClick();
 tree=h.render();toggle=find(tree,n=>n.props?.['aria-label']==='파일 확장자 표시');assert.equal(toggle.props['aria-checked'],false);
 assert.equal(store(JSON.parse(storage.get('tiles-explorer:explorerPreferences'))).preferences.getExplorerPreferences().showExtensions,false);
 toggle.props.onClick();assert.equal(p.getExplorerPreferences().showExtensions,true);
});

test('extension hiding preserves directories, dotfiles, extensionless names and original data',()=>{
 const {fileDisplayName:name}=load('../../library/file-explorer-lib/src/lib/displayName.ts');
 for(const [original,expected] of [['보고서.pdf','보고서'],['archive.tar.gz','archive.tar'],['.gitignore','.gitignore'],['README','README'],['name.','name.'],['photo.JPG','photo']]){
  const entry={name:original,isDir:false};assert.equal(name(entry,false),expected);assert.equal(name(entry,true),original);assert.equal(entry.name,original);
 }
 assert.equal(name({name:'folder.name',isDir:true},false),'folder.name');
});

test('settings popover escapes pane clipping and positions within viewport at 200 percent zoom',()=>{
 const {preferences:p}=store(), events=new Map();let shown=0,focused=0;
 const button={offsetWidth:28,getBoundingClientRect:()=>({width:56,right:600,bottom:80}),focus(){focused++}};
 const panel={style:{},showPopover(){shown++},querySelector:()=>({focus(){}}),getBoundingClientRect:()=>({width:260,height:360})};
 const h=fixture('../../../library/file-explorer-lib/src/components/Toolbar.tsx',{'../lib/explorerPreferences':p},{
  document:{addEventListener:(key,fn)=>events.set(key,fn),removeEventListener:key=>events.delete(key)},
  window:{innerWidth:800,innerHeight:600,addEventListener(){},removeEventListener(){}},
 });
 let tree=h.render({showHidden:false,viewMode:'details',filterText:''});
 find(tree,n=>n.props?.title==='탐색기 표시 설정').props.onClick();
 tree=h.render(undefined,next=>{
  find(next,n=>n.props?.style?.position==='relative').props.ref.current={querySelector:()=>button};
  find(next,n=>n.props?.className==='fe-settings-panel').props.ref.current=panel;
 });
 assert.equal(find(tree,n=>n.props?.className==='fe-settings-panel').props.popover,'manual');
 assert.equal(shown,1);assert.equal(panel.style.left,'170px');assert.equal(panel.style.top,'42px');assert.equal(panel.style.maxHeight,'292px');
 events.get('keydown')({key:'Escape',preventDefault(){},stopPropagation(){},stopImmediatePropagation(){}});tree=h.render();
 assert.equal(find(tree,n=>n.props?.className==='fe-settings-panel'),null);assert.equal(focused,1);
});
