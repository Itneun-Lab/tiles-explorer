const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');const ts=require('typescript');
const {find}=require('./helpers/hookFixture.cjs');
function functions(file,names,globals={}){
 const source=ts.createSourceFile(file,fs.readFileSync(path.resolve(__dirname,file),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);const selected=[];
 function visit(node){if(ts.isFunctionDeclaration(node)&&names.includes(node.name?.text))selected.push(node.getText(source));ts.forEachChild(node,visit);}visit(source);
 assert.equal(selected.length,names.length);const exports={};
 const jsx=(type,props)=>({type,props});
 const code=ts.transpileModule(selected.join('\n')+'\n'+names.map(name=>`exports.${name}=${name};`).join('\n'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 // Focus-origin helpers as after a key (focus-origin.test.cjs covers the mouse case).
 vm.runInNewContext(code,{exports,require:()=>({jsx,jsxs:jsx}),lastInputOrigin:()=>'keyboard',focusVisibility:()=>({}),postFocusOriginRef:{current:'keyboard'},...globals});return exports;
}
const list='../../library/file-explorer-lib/src/components/FileList.tsx';
test('drive and share roots cannot open a delete confirmation, and requests snapshot paths',()=>{
 for(const current of ['', 'D:\\work']){
  let request=null;const f=functions(list,['doDelete'],{path:current,deletingRef:{current:false},alert(){},setDeleteRequest:next=>request=next});
  for(const target of ['D:\\','C:/','\\\\server\\share\\'])f.doDelete([target],true);
  assert.equal(request,null);
  if(current){const paths=['D:\\work\\file.txt'];f.doDelete(paths,true);paths[0]='D:\\other.txt';assert.equal(request.paths[0],'D:\\work\\file.txt');}
 }
});
test('recycle failure never escalates to permanent deletion',async()=>{
 let permanent=0;const alerts=[];
 const f=functions(list,['performDelete'],{deletingRef:{current:false},sorted:[],postDeleteFocusRef:{current:null},deleteItems:async()=>permanent++,recycleItems:async()=>({status:'failed',canPermanent:true,message:'failed'}),alert:message=>alerts.push(message),setSelected(){},load(){}});
 await f.performDelete(['D:\\file.txt'],false);assert.equal(permanent,0);assert.equal(alerts.length,1);
});
test('a refused recycle keeps the selection and does not claim anything was processed',async()=>{
 let permanent=0,cleared=0,loads=0;const alerts=[];
 const f=functions(list,['performDelete'],{deletingRef:{current:false},sorted:[],postDeleteFocusRef:{current:null},deleteItems:async()=>permanent++,recycleItems:async()=>({status:'refused',canPermanent:true,message:'nothing moved'}),alert:message=>alerts.push(message),setSelected(){cleared++;},load(){loads++;}});
 await f.performDelete(['D:\\report.'],false);
 assert.deepEqual(alerts,['nothing moved']);assert.equal(permanent,0);assert.equal(cleared,0);assert.equal(loads,0);
});
test('an outstanding deletion cannot be submitted twice',async()=>{
 let complete,calls=0;const deletingRef={current:false};const wait=new Promise(resolve=>complete=resolve);
 const f=functions(list,['performDelete'],{deletingRef,sorted:[],postDeleteFocusRef:{current:null},deleteItems:async()=>{calls++;await wait;},setSelected(){},load(){},alert(){}});
 const first=f.performDelete(['D:\\file.txt'],true);await f.performDelete(['D:\\file.txt'],true);assert.equal(calls,1);complete();await first;assert.equal(deletingRef.current,false);
});
test('dangerous confirmation focuses cancel and submits only once',()=>{
 let calls=0;const f=functions('../../library/file-explorer-lib/src/components/Dialog.tsx',['ConfirmDialog'],{useEscape(){},useLayoutEffect(){},trapKeys(){},useRef:value=>({current:value})});
 const tree=f.ConfirmDialog({title:'삭제',danger:true,onConfirm:()=>calls++,onCancel(){}});
 const cancel=find(tree,n=>n.type==='button'&&n.props.children==='취소');const confirm=find(tree,n=>n.type==='button'&&n.props.children==='확인');
 assert.equal(cancel.props.autoFocus,true);assert.equal(confirm.props.autoFocus,false);confirm.props.onClick();confirm.props.onClick();assert.equal(calls,1);
});
test('confirmation restores prior focus and falls back to the list when its original control disappears',()=>{
 const calls=[],effects=[];
 const list={focus(){calls.push('list');}};
 const origin={isConnected:true,focus(){calls.push('origin');},closest:()=>({querySelector:()=>list})};
 const f=functions('../../library/file-explorer-lib/src/components/Dialog.tsx',['ConfirmDialog'],{
  useEscape(){},trapKeys(){},useRef:value=>({current:value}),useLayoutEffect:setup=>effects.push(setup),document:{activeElement:origin},
 });
 const tree=f.ConfirmDialog({title:'삭제',danger:true,onConfirm(){},onCancel(){}});
 find(tree,n=>n.type==='button'&&n.props.children==='취소').props.ref.current={focus(){calls.push('cancel');}};
 const cleanup=effects[0]();cleanup();
 const strictCleanup=effects[0]();assert.deepEqual(calls,['cancel','origin','cancel']);
 origin.isConnected=false;strictCleanup();assert.equal(calls.at(-1),'list');
});
test('unrestricted CLI permission is scoped to the current app session',()=>{
 const source=fs.readFileSync(path.resolve(__dirname,'../../app/src/state/cliprefs.ts'),'utf8');
 function session(){const entries=new Map(),exports={};vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports,sessionStorage:{getItem:key=>entries.get(key),setItem:(key,value)=>entries.set(key,value)},localStorage:{getItem(){throw Error('must not reuse persistent permission');}}});return exports;}
 const current=session();assert.equal(current.loadYolo(),false);current.saveYolo(true);assert.equal(current.loadYolo(),true);assert.equal(session().loadYolo(),false);
});
