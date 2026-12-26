const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const cache = new Map();
function load(file) {
 file=path.resolve(__dirname,file);
 if(cache.has(file))return cache.get(file);
 const exports={};cache.set(file,exports);
 const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 vm.runInNewContext(source,{exports,localStorage:{getItem:()=>null},require:name=>{
  if(name==='@tauri-apps/api/core')return {invoke:()=>{throw Error('Native IPC must not run while rendering');}};
  if(name==='./HelpPanel')return {default:()=>null};
  if(name==='./Terminal')return {default:React.forwardRef((props,ref)=>React.createElement('div',{'data-terminal':props.id}))};
  if(name.startsWith('.')){
   const base=path.resolve(path.dirname(file),name);
   return load(fs.existsSync(base+'.tsx')?base+'.tsx':base+'.ts');
  }
  return require(name);
 }});
 return exports;
}
const CmdShell=load('../../library/cmd-lib/src/components/CmdShell.tsx').default;
for(const initialCli of ['cmd','powershell','claude'])test(`${initialCli} embedded console has one terminal and title without a tab bar`,()=>{
 const markup=renderToStaticMarkup(React.createElement(CmdShell,{initialCli,singleMode:true,hideHelp:true}));
 assert.equal((markup.match(/data-terminal=/g)||[]).length,1);
 assert.ok(markup.includes('cm-qb-title'));
 assert.ok(!markup.includes('cm-tabbar'));
});
test('standalone shell still offers its existing terminal tab bar',()=>{
 const markup=renderToStaticMarkup(React.createElement(CmdShell,{initialCli:'cmd',hideHelp:true}));
 assert.ok(markup.includes('cm-tabbar'));
 assert.equal((markup.match(/data-terminal=/g)||[]).length,1);
});
function confirmationFixture() {
 const slots=[];let cursor=0;const cleanups=[];
 const hooks={...React,
  useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return [slots[i],value=>{slots[i]=value;}];},
  useRef:initial=>{const i=cursor++;if(!(i in slots))slots[i]={current:initial};return slots[i];},
  useCallback:fn=>{cursor++;return fn;},
  useEffect:fn=>{const i=cursor++;if(!(i in slots)){slots[i]=true;const cleanup=fn();if(cleanup)cleanups.push(cleanup);}},
 };
 const exports={};
 const source=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/components/useConfirm.tsx'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 vm.runInNewContext(source,{exports,require:name=>name==='react'?hooks:name==='./usePopup'?{usePopup:()=>({onKeyDown(){}})}:name==='./popupCore'?{}:require(name)});
 return {render:()=>{cursor=0;return exports.useConfirm('ink');},unmount:()=>cleanups.forEach(fn=>fn())};
}
test('confirmation accepts only an explicit confirmation; cancellation resolves false',async()=>{
 const fixture=confirmationFixture();
 const first=fixture.render().confirm('닫을까요?');
 const duplicate=fixture.render().confirm('다른 작업');
 assert.equal(await duplicate,false);
 fixture.render().confirmation.props.finish(false);
 assert.equal(await first,false);
 assert.equal(fixture.render().confirmation,null);
 const second=fixture.render().confirm('닫을까요?');
 fixture.render().confirmation.props.finish(true);
 assert.equal(await second,true);
});
test('unmounting the owner cancels a pending destructive operation',async()=>{
 const fixture=confirmationFixture();const pending=fixture.render().confirm('닫을까요?');
 fixture.unmount();assert.equal(await pending,false);
});
