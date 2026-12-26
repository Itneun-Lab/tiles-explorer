const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=ts.createSourceFile('FileList.tsx',fs.readFileSync(path.resolve(__dirname,'../../library/file-explorer-lib/src/components/FileList.tsx'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const effects=[];
(function walk(node){if(ts.isCallExpression(node)&&node.expression.getText(source)==='useEffect')effects.push(node.arguments[0].getText(source));ts.forEachChild(node,walk);})(source);
function run(marker,globals){const body=effects.find(text=>text.includes(marker));assert.ok(body);return vm.runInNewContext(ts.transpileModule(`(${body})()`,{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText,globals);}
test('refreshing an emptied directory removes ghost selection but navigation loading does not',()=>{
 for(const loadedPath of ['D:\\folder',null]){
  let selected=new Set(['D:\\folder\\removed.txt']),anchor=[...selected][0],cursor=anchor;
  run('const visible = new Set(entries.map',{
   path:'D:\\folder',loadedPath,entries:[],
   setSelected:fn=>selected=fn(selected),setLastSelected:fn=>anchor=fn(anchor),setSelCursor:fn=>cursor=fn(cursor),
  });
  assert.equal(selected.size,loadedPath?0:1);assert.equal(anchor,loadedPath?null:'D:\\folder\\removed.txt');assert.equal(cursor,anchor);
 }
});
test('a change during rename and a failed refresh are retried without waiting for another disk change',async()=>{
 let timer,signature='old',reads=0,fail=false;const shown=[],renamingPathRef={current:null};
 const cleanup=run('const BASE_MS = 2000',{
  path:'D:\\folder',containerRef:{current:{offsetParent:{}}},renamingPathRef,
  document:{hidden:false,addEventListener(){},removeEventListener(){}},
  setTimeout:fn=>{timer=fn;return 1;},clearTimeout(){},
  dirSignature:async()=>signature,listDirectory:async()=>{++reads;if(fail)throw Error('temporary failure');return [{name:'new'}];},setEntries:value=>shown.push(value),
 });
 const settle=()=>new Promise(resolve=>setImmediate(resolve));await settle();
 signature='new';renamingPathRef.current='editing';timer();await settle();assert.equal(reads,0);
 renamingPathRef.current=null;fail=true;timer();await settle();assert.equal(reads,1);
 fail=false;timer();await settle();assert.equal(reads,2);assert.equal(shown.length,1);cleanup();
});
test('a watched folder that disappears is reported once; a network blip is not',async()=>{
 const fileName={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../../library/file-explorer-lib/src/lib/fileName.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:fileName,require:()=>({josa:word=>word})});
 for(const [error,expected] of [["Cannot read 'D:\folder': 지정된 경로를 찾을 수 없습니다. (os error 3)",1],["Cannot read 'D:\folder': 네트워크 이름을 찾을 수 없습니다. (os error 67)",0]]){
  let timer,signature='1-1';const missing=[];
  const cleanup=run('const BASE_MS = 2000',{
   path:'D:\folder',containerRef:{current:{offsetParent:{}}},renamingPathRef:{current:null},
   document:{hidden:false,addEventListener(){},removeEventListener(){}},
   setTimeout:fn=>{timer=fn;return 1;},clearTimeout(){},isNotFoundError:fileName.isNotFoundError,
   directoryMissingRef:{current:p=>missing.push(p)},setError(){},
   dirSignature:async()=>signature,listDirectory:async()=>{throw Error(error);},setEntries(){},
  });
  const settle=()=>new Promise(resolve=>setImmediate(resolve));await settle();
  signature='';timer();await settle();timer();await settle();
  assert.equal(missing.length,expected,error);if(expected)assert.equal(missing[0],'D:\folder');cleanup();
 }
});
