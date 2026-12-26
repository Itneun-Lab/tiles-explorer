const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
function themeStore(raw){
 const exports={},timers=new Map(),writes=[];let id=0;
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../src/state/theme.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{
  exports,localStorage:{getItem:()=>raw,setItem:(key,value)=>writes.push([key,value])},setTimeout:fn=>{timers.set(++id,fn);return id;},clearTimeout:id=>timers.delete(id),
 });
 return {exports,writes,flush(){for(const fn of timers.values())fn();timers.clear();}};
}
test('all eight saved themes survive loading; existing ink users keep their ID',()=>{
 for(const id of ['sumuk','ink','light','githublight','classic-light','classic-dark','vscode-light','vscode-dark'])assert.equal(themeStore(id).exports.loadTheme(),id);
 assert.equal(themeStore('dark').exports.loadTheme(),'ink');
 assert.equal(themeStore('unknown').exports.loadTheme(),'ink');
 assert.equal(themeStore('aurora').exports.loadTheme(),'ink');
 assert.equal(themeStore('porcelain').exports.loadTheme(),'githublight');
});
test('new theme persistence writes only the final choice',()=>{
 const s=themeStore(null);s.exports.saveTheme('classic-light');s.exports.saveTheme('vscode-dark');s.flush();
 assert.deepEqual(s.writes,[['tiles-explorer:theme','vscode-dark']]);
});
test('theme choices list each saved theme once',()=>{
 const ids=themeStore(null).exports.THEME_CHOICES.map(([id])=>id);
 assert.deepEqual([...ids].sort(),['classic-dark','classic-light','githublight','ink','light','sumuk','vscode-dark','vscode-light']);
});
function functions(file,names,globals){
 const source=ts.createSourceFile(file,fs.readFileSync(path.resolve(__dirname,file),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);const parts=[];
 source.forEachChild(node=>{if(ts.isFunctionDeclaration(node)&&names.includes(node.name?.text))parts.push(node.getText(source));});
 const exports={};vm.runInNewContext(ts.transpileModule(parts.join('\n')+names.map(name=>`\nexports.${name}=${name};`).join(''),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports,...globals});return exports;
}
test('terminal uses light ANSI colors for light and actual theme tokens for its surface',()=>{
 const {isLightTheme,terminalTheme}=functions('../../library/cmd-lib/src/components/Terminal.tsx',['isLightTheme','terminalTheme'],{
  LIGHT_THEME:{background:'#fff',foreground:'#000',cursor:'#000',cursorAccent:'#fff',blue:'light-blue'},
  DARK_THEME:{background:'#000',foreground:'#fff',cursor:'#fff',cursorAccent:'#000',blue:'dark-blue'},
  getComputedStyle:()=>({getPropertyValue:name=>({'--w-field':'#151d19','--w-text1':'#e7eee9','--w-accent':'#91c5ab','--w-sel-bg':'rgba(145,197,171,.17)'}[name]??'')}),
 });
 assert.equal(isLightTheme('light'),true);assert.equal(isLightTheme('ink'),false);
 for(const id of ['classic-light','vscode-light']){assert.equal(isLightTheme(id),true);assert.equal(terminalTheme(id,null).blue,'light-blue');}
 for(const id of ['classic-dark','vscode-dark']){assert.equal(isLightTheme(id),false);assert.equal(terminalTheme(id,null).blue,'dark-blue');}
 assert.equal(terminalTheme('light',null).blue,'light-blue');
 const actual=terminalTheme('ink',{});assert.equal(actual.background,'#151d19');assert.equal(actual.cursor,'#91c5ab');assert.equal(actual.foreground,'#e7eee9');
});
test('light uses the light editor; sumuk and refined ink retain dark syntax highlighting',()=>{
 const oneDark={dark:true};const {themeExtensions}=functions('../../library/markdown-lib/src/components/Editor.tsx',['themeExtensions'],{oneDark});
 assert.equal(themeExtensions('light').length,0);assert.equal(themeExtensions('sumuk')[0],oneDark);assert.equal(themeExtensions('ink')[0],oneDark);
 for(const id of ['classic-light','vscode-light'])assert.equal(themeExtensions(id).length,0);
 for(const id of ['classic-dark','vscode-dark'])assert.equal(themeExtensions(id)[0],oneDark);
});
