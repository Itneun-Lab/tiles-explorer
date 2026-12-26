const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find}=require('./helpers/hookFixture.cjs');

function host({maximized=false,tauri=true}={}){
 const state={maximized,resized:null,unlistened:0,calls:[]};
 const win={
  isMaximized:async()=>{state.calls.push('isMaximized');return state.maximized;},
  onResized:async handler=>{state.resized=handler;return()=>{state.unlistened++;state.resized=null;};},
  toggleMaximize:async()=>{state.calls.push('toggle');state.maximized=!state.maximized;},
  minimize:async()=>{},close:async()=>{},
 };
 const f=fixture('../../src/components/TitleBar.tsx',{
  '@tauri-apps/api/app':{getVersion:async()=>'9.8.7'},
  '@tauri-apps/api/core':{isTauri:()=>tauri},
  '@tauri-apps/api/window':{getCurrentWindow:()=>win},
  './InfoDialog':{default:'info-dialog'},'../state/credits':{CREDITS:[]},
 });
 return {f,state};
}
const maxButton=tree=>find(tree,node=>node.type==='button'&&/최대화|복원/.test(node.props?.['aria-label']??''));
const restoreIcon=button=>Boolean(find(button,node=>node.type==='path'&&/M5\.5 5\.5/.test(node.props?.d??'')));

test('a maximized window shows the restore icon and label after mount',async()=>{
 const {f}=host({maximized:true});
 f.render({});const tree=await f.settle();const button=maxButton(tree);
 assert.equal(button.props['aria-label'],'이전 크기로 복원');assert.equal(button.props.title,'이전 크기로 복원');
 assert.ok(restoreIcon(button));f.unmount();
});

test('the title and the info dialog show the version of the running app',async()=>{
 const {f}=host();
 f.render({});const tree=await f.settle();
 assert.equal(find(tree,node=>node.props?.className==='app-version-label').props.children,'9.8.7');
 assert.equal(find(tree,node=>node.type==='info-dialog').props.appVersion,'9.8.7');
 f.unmount();
});

test('resize events and the button keep the icon in sync with the real window state',async()=>{
 const {f,state}=host();
 f.render({});let tree=await f.settle();
 assert.equal(maxButton(tree).props['aria-label'],'최대화 / 복원');assert.ok(!restoreIcon(maxButton(tree)));
 state.maximized=true;state.resized({payload:{width:1920,height:1080}});tree=await f.settle();
 assert.equal(maxButton(tree).props['aria-label'],'이전 크기로 복원');
 maxButton(tree).props.onClick();tree=await f.settle();
 assert.equal(state.maximized,false);assert.equal(maxButton(tree).props['aria-label'],'최대화 / 복원');
 f.unmount();
});

test('unmount stops listening, including a listener that resolves after unmount',async()=>{
 const {f,state}=host();
 f.render({});await f.settle();f.unmount();assert.equal(state.unlistened,1);
 const late=host();late.f.render({});late.f.unmount();await late.f.settle();
 assert.equal(late.state.unlistened,1);
});

test('outside Tauri the titlebar never calls window state APIs',async()=>{
 const {f,state}=host({tauri:false});
 f.render({});await f.settle();
 assert.equal(state.resized,null);assert.deepEqual(state.calls,[]);f.unmount();
});

test('the window buttons do not take keyboard focus on a mouse press, so a window brought back keeps it in the pane',async()=>{
 const {f}=host();
 f.render({});const tree=await f.settle();
 for(const label of ['최소화','최대화 / 복원','닫기']){
  const button=find(tree,node=>node.type==='button'&&node.props?.['aria-label']===label);
  assert.ok(button,label);
  let prevented=false;button.props.onMouseDown({preventDefault:()=>{prevented=true;}});
  assert.ok(prevented,`${label}: mousedown keeps focus where it was`);
 }
 // Buttons that open the app's own popups keep their usual focus behaviour.
 const info=find(tree,node=>node.type==='button'&&node.props?.['aria-label']==='라이브러리 정보');
 assert.equal(info.props.onMouseDown,undefined);
 f.unmount();
});
