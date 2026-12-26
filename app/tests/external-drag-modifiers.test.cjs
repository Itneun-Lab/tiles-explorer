const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');const ts=require('typescript');
// The drop rule lives in fileDrop.ts (shared with the dragover cursor); run the real one.
const fileDrop={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../../library/file-explorer-lib/src/lib/fileDrop.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:fileDrop});
for(const component of ['FileList','FileTree']){
 const file=path.resolve(__dirname,`../../library/file-explorer-lib/src/components/${component}.tsx`);const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let handler;
 function visit(node){if(component==='FileList'&&ts.isFunctionDeclaration(node)&&node.name?.text==='handleRootDrop')handler=node.getText(source);if(component==='FileTree'&&ts.isVariableDeclaration(node)&&node.name.getText(source)==='handleNodeDrop')handler='const handleNodeDrop = '+node.initializer.arguments[0].getText(source)+';';ts.forEachChild(node,visit);}visit(source);
 const name=component==='FileList'?'handleRootDrop':'handleNodeDrop';const code=ts.transpileModule(handler+`\nexports.drop=${name};`,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
 for(const [label,ctrlKey,shiftKey,expected] of [['external default',false,false,'copy'],['external Ctrl',true,false,'copy'],['external Shift',false,true,'move'],['external Ctrl+Shift',true,true,'copy']])test(`${component}: ${label}`,async()=>{
  const exports={},calls=[];vm.runInNewContext(code,{exports,path:'D:\\destination',hasTilesMime:()=>true,isFileDrag:()=>true,isInternalDrag:()=>false,planDrop:fileDrop.planDrop,resolveDropPaths:async()=>['C:\\source\\file.txt'],updateDropFolder(){},setDropTargetPath(){},dropDepthRef:{current:1},setIsDropOver(){},setError(error){throw Error(error)},setRenameError(error){throw Error(error)},onDropPaste:(paths,op,destination)=>calls.push({op,destination})});
  await exports.drop({preventDefault(){},stopPropagation(){},ctrlKey,shiftKey,dataTransfer:{},target:{closest:()=>null}},'D:\\destination');assert.equal(calls[0]?.op,expected);assert.equal(calls[0]?.destination,'D:\\destination');
 });
}
