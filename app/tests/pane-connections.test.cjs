const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture,find,loadPure}=require('./helpers/hookFixture.cjs');
const links=loadPure('../../src/state/panelLinks.ts');
const layout=()=>({panes:[{id:'source',type:'folder',path:'Q:\\QA'},
 {id:'preview',type:'view',previewSourceId:'source',previewLocked:false,path:'old.pdf'},
 {id:'other',type:'view',path:'independent.pdf'}]});
test('clearing the source selection clears only unlocked linked previews',()=>{
 let state=layout();
 let next=links.previewSelection(state,'source',null);
 assert.equal(next.panes[1].path,'');
 assert.equal(next.panes[2],state.panes[2]);
 assert.equal(links.previewSelection(next,'source',null),next);
 state=links.previewLock(state,'preview',true);
 assert.equal(links.previewSelection(state,'source',null),state);
 next=links.previewLock(state,'preview',false,null);
 assert.equal(next.panes[1].path,'');
});
test('unlock with unknown selection preserves the saved preview and unlink stops following',()=>{
 const state=layout();
 assert.equal(links.previewLock(state,'preview',false).panes[1].path,'old.pdf');
 const unlinked=links.previewLock(state,'preview',null);
 assert.equal(links.previewSelection(unlinked,'source',null),unlinked);
});
function setup(){
 const replies=[],paths=[],folders=new Set(['D:\folder']);
 const f=fixture('../../src/panes/ViewPane.tsx',{
  '../../../library/file-domain/formats':loadPure('../../../library/file-domain/formats.ts'),
  '../components/DocumentGate':{default:'gate'},'../components/PaneMenu':{default:'menu'},
  './viewerSession':loadPure('../../src/panes/viewerSession.ts'),
  '../state/uiprefs':{fixedCoord:x=>x},
  '@tauri-apps/api/core':{convertFileSrc:p=>p,invoke:async(command,args)=>command==='path_is_dir'?folders.has(args.path):({content:'',encoding:'utf-8'})},
  'file-explorer-lib':{resolveDropPaths:()=>new Promise(resolve=>replies.push(resolve)),isFileDrag:data=>(data.types??['Files']).includes('Files')},
 });
 const props={pane:{id:'preview',type:'view',path:'original.pdf'},theme:'light',active:true,onSetPath:(id,path)=>paths.push({id,path}),onReconfigure(){}};
 const drop=tree=>find(tree,n=>n.props?.onDrop).props.onDrop({preventDefault(){},dataTransfer:{}});
 return {f,props,drop,replies,paths,folders};
}
test('a drop resolved after an external file selection cannot replace that selection',async()=>{
 const {f,props,drop,replies,paths}=setup();
 const pending=drop(f.render(props));
 f.render({...props,pane:{...props.pane,path:'new.pdf'}});
 replies[0](['late.pdf']);await pending;
 assert.deepEqual(paths,[]);f.unmount();
});
test('only the most recent drop applies when native path resolution finishes out of order',async()=>{
 const {f,props,drop,replies,paths}=setup();
 const tree=f.render(props),old=drop(tree),latest=drop(tree);
 replies[1](['latest.pdf']);await latest;
 replies[0](['old.pdf']);await old;
 assert.deepEqual(paths,[{id:'preview',path:'latest.pdf'}]);f.unmount();
});
test('unmount and tab deactivation invalidate pending drops even after returning to the tab',async()=>{
 for(const unmount of [false,true]){
  const {f,props,drop,replies,paths}=setup();
  const pending=drop(f.render(props));
  if(unmount)f.unmount();else {f.render({...props,active:false});f.render(props);}
  replies[0](['late.pdf']);await pending;
  assert.deepEqual(paths,[]);if(!unmount)f.unmount();
 }
});
test('an active unchanged pane accepts a resolved file drop once',async()=>{
 const {f,props,drop,replies,paths}=setup();
 const pending=drop(f.render(props));replies[0](['open.pdf']);await pending;
 assert.deepEqual(paths,[{id:'preview',path:'open.pdf'}]);f.unmount();
});
test('viewer drops: folders and unresolvable payloads show a visible error; tab drags are not accepted',async()=>{
 const {f,props,drop,replies,paths}=setup();
 let tree=f.render(props);
 const pane=tree=>find(tree,n=>n.props?.onDrop);
 // A tab being reordered is not a file drag: no highlight, no preventDefault, no drop handling.
 let prevented=false;const tabDrag={preventDefault(){prevented=true;},dataTransfer:{types:['application/x-tiles-tab'],dropEffect:'move'}};
 pane(tree).props.onDragOver(tabDrag);tree=await f.settle();
 assert.equal(prevented,false);assert.ok(!pane(tree).props.className.includes('drop-target'));
 await pane(tree).props.onDrop(tabDrag);assert.equal(replies.length,0);
 // A dropped folder is reported, not opened (it used to fall through to the hex viewer).
 let pending=drop(tree);replies[0](['D:\folder']);await pending;tree=await f.settle();
 assert.deepEqual(paths,[]);
 assert.match(find(tree,n=>n.props?.className==='view-drop-error').props.children,/폴더는 뷰어에서 열 수 없습니다/);
 // An empty resolution is reported too.
 pending=drop(tree);replies[1]([]);await pending;tree=await f.settle();
 assert.match(find(tree,n=>n.props?.className==='view-drop-error').props.children,/파일 경로를 찾지 못했습니다/);
 f.unmount();
});
