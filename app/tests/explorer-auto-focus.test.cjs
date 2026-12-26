const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
// Execute the production effect, keeping renderer/layout dependencies outside this unit.
const source=ts.createSourceFile('FileList.tsx',fs.readFileSync(path.join(__dirname,'../../library/file-explorer-lib/src/components/FileList.tsx'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let effect;function visit(node){if(ts.isCallExpression(node)&&node.expression.getText(source)==='useEffect'&&node.arguments[1]?.getText(source)==='[path, focusOnPathChange]')effect=node.arguments[0].getText(source);ts.forEachChild(node,visit);}visit(source);assert.ok(effect);
function focusCase(kind,inputSeen=true){
 const calls=[],body={},owner={contains:target=>['own-list','own-toolbar','tree','input'].includes(target.kind)};
 const active=kind==='body'?body:{kind,closest:()=>['tree','input'].includes(kind)?{}:null};
 const exports={};vm.runInNewContext(ts.transpileModule('exports.run = '+effect,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{
  exports,inputSeen,document:{body,activeElement:active},focusOnPathChange:true,containerRef:{current:{getBoundingClientRect:()=>({width:300}),closest:()=>owner,focus:options=>calls.push(options)}},
 });exports.run();return calls;
}
test('directory auto-focus preserves workspace tabs, dialogs, other panes and text editing',()=>{
 for(const kind of ['workspace-tab','dialog','other-viewer','other-explorer','tree','input'])assert.equal(focusCase(kind).length,0,kind);
});
test('directory navigation focuses its own working area and initial empty focus without scrolling',()=>{
 for(const kind of ['body','own-list','own-toolbar']){const calls=focusCase(kind);assert.equal(calls.length,1,kind);assert.equal(calls[0].preventScroll,true);}
});

test('before any key or click the list takes focus without the keyboard outline; after input the browser decides',()=>{
 assert.equal(focusCase('body',false)[0].focusVisible,false);
 assert.equal('focusVisible' in focusCase('body',true)[0],false);
});

// The list's own mousedown handler focuses it from script. Chromium draws a script focus as keyboard focus
// until a mouse focus has happened, so clicking another pane's list right after startup showed the outline.
test('a mouse press that focuses the list never shows the keyboard outline',()=>{
 let handler;(function find(node){if(ts.isJsxAttribute(node)&&node.name.getText(source)==='onMouseDown'&&node.initializer?.getText(source).includes('containerRef.current?.contains(document.activeElement)'))handler=node.initializer.expression.getText(source);ts.forEachChild(node,find);})(source);
 assert.ok(handler);
 const calls=[],exports={};
 vm.runInNewContext(ts.transpileModule('exports.run = '+handler,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{
  exports,document:{activeElement:{}},nativeCandidateRef:{},renamingPathRef:{current:null},supportsNativeFileDrag:()=>false,
  containerRef:{current:{contains:()=>false,focus:options=>calls.push(options)}},
 });
 exports.run({button:0,target:{closest:()=>null}});
 assert.equal(calls.length,1);assert.equal(calls[0].preventScroll,true);assert.equal(calls[0].focusVisible,false);
});

test('a mouse press on the explorer panel focuses it without the keyboard outline',()=>{
 const explorer=ts.createSourceFile('FileExplorer.tsx',fs.readFileSync(path.join(__dirname,'../../library/file-explorer-lib/src/components/FileExplorer.tsx'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let fn;(function find(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='handlePanelMouseDown')fn=node.getText(explorer);ts.forEachChild(node,find);})(explorer);
 assert.ok(fn);
 const calls=[],exports={};
 vm.runInNewContext(ts.transpileModule(fn+'\nexports.run = handlePanelMouseDown;',{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{
  exports,document:{activeElement:null},panelRef:{current:{focus:options=>calls.push(options)}},
 });
 exports.run({target:{closest:()=>null}});
 assert.equal(calls.length,1);assert.equal(calls[0].preventScroll,true);assert.equal(calls[0].focusVisible,false);
});
