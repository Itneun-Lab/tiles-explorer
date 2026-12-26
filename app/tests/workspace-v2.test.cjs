const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {fixture,find}=require('./helpers/hookFixture.cjs');
function preferences(storage,blocked=false){
 const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/state/uiprefs.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports,localStorage:{getItem:key=>{if(blocked)throw Error('blocked');return storage.get(key)??null;},setItem:(key,value)=>{if(blocked)throw Error('blocked');storage.set(key,value);}}});return exports;
}
test('v2 defaults to vertical tabs and preserves explicit legacy horizontal choice',()=>{
 const data=new Map(),p=preferences(data);
 assert.equal(p.loadTabOrientation(),'vertical');
 data.set('tiles-explorer:tabOrientation','horizontal');assert.equal(p.loadTabOrientation(),'horizontal');
 p.saveTabOrientation('vertical');assert.equal(p.loadTabOrientation(),'vertical');
 assert.equal(preferences(new Map(),true).loadTabOrientation(),'vertical');
});
test('workspace rail collapse persists separately without modifying saved tab layouts',()=>{
 const data=new Map([['tiles-explorer:app:v1','saved workspaces']]),p=preferences(data);
 assert.equal(p.loadWorkspaceRailCollapsed(),false);p.saveWorkspaceRailCollapsed(true);assert.equal(p.loadWorkspaceRailCollapsed(),true);
 p.saveWorkspaceRailCollapsed(false);assert.equal(p.loadWorkspaceRailCollapsed(),false);assert.equal(data.get('tiles-explorer:app:v1'),'saved workspaces');
 const blocked=preferences(new Map(),true);assert.equal(blocked.loadWorkspaceRailCollapsed(),false);assert.doesNotThrow(()=>blocked.saveWorkspaceRailCollapsed(true));
});
test('titlebar search and window controls are keyboard-accessible buttons with correct actions',()=>{
 const calls=[];const f=fixture('../../src/components/TitleBar.tsx',{
  '@tauri-apps/api/app':{getVersion:async()=>'0'},
  '@tauri-apps/api/core':{isTauri:()=>false},
  '@tauri-apps/api/window':{getCurrentWindow:()=>({minimize:()=>calls.push('minimize'),toggleMaximize:()=>calls.push('maximize'),close:()=>calls.push('close')})},
  './InfoDialog':{default:'info-dialog'},'../state/credits':{CREDITS:[]},
 });
 const tree=f.render({onOpenPalette:()=>calls.push('search'),onToggleHelp:()=>calls.push('help'),helpActive:true});
 for(const [label,action] of [['명령 검색','search'],['명령어 도움말','help'],['최소화','minimize'],['최대화 / 복원','maximize'],['닫기','close']]){
  const button=find(tree,node=>node.props?.['aria-label']===label);assert.equal(button.type,'button');button.props.onClick();assert.equal(calls.at(-1),action);
 }
 assert.equal(find(tree,node=>node.props?.['aria-label']==='명령어 도움말').props['aria-pressed'],true);f.unmount();
});
