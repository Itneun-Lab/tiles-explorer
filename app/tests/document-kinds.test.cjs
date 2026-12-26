const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {loadPure}=require('./helpers/hookFixture.cjs');

// The real extension tables and detectKind from ViewPane.tsx, without the component around them.
function loadDetectKind(){
  const source=ts.createSourceFile('ViewPane.tsx',fs.readFileSync(path.resolve(__dirname,'../src/panes/ViewPane.tsx'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const parts=[];
  source.forEachChild(node=>{
    if(ts.isVariableStatement(node)&&/^const (\w+_EXTS|TEXT_EXT_TO_LANG)\b/.test(node.getText(source)))parts.push(node.getText(source));
    if(ts.isFunctionDeclaration(node)&&['fileExt','detectKind'].includes(node.name?.text))parts.push(node.getText(source));
  });
  const exports={};
  vm.runInNewContext(ts.transpileModule(parts.join('\n')+'\nexports.detectKind=detectKind;',{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports,...loadPure('../../../library/file-domain/formats.ts')});
  return exports.detectKind;
}

test('Word documents open in the Word viewer whatever OOXML extension they carry',()=>{
  const detectKind=loadDetectKind();
  for(const file of ['D:\\문서\\보고서.docx','D:/a/macro.DOCM','C:\\t\\양식.dotx','C:\\t\\양식.dotm'])assert.equal(detectKind(file),'docx',file);
});

test('PowerPoint decks open in the PowerPoint viewer whatever OOXML extension they carry',()=>{
  const detectKind=loadDetectKind();
  for(const file of ['D:\a.pptx','D:\a.PPTM','D:\a.ppsx','D:\a.ppsm','D:\a.potx','D:\a.potm'])assert.equal(detectKind(file),'pptx',file);
});

test('document formats without a renderer show the "open in the system app" card, not a hex dump',()=>{
  const detectKind=loadDetectKind();
  for(const file of ['D:\\a.doc','D:\\a.dot','D:\\a.ppt','D:\\a.pps','D:\\a.rtf','D:\\a.odt','D:\\a.odp'])assert.equal(detectKind(file),'legacy-office',file);
  // Formats that do have a viewer keep it.
  assert.equal(detectKind('D:\\a.xls'),'xlsx');assert.equal(detectKind('D:\\a.ods'),'xlsx');
  assert.equal(detectKind('D:\\a.hwp'),'hwp');assert.equal(detectKind('D:\\a.hwpx'),'hwp');
  assert.equal(detectKind('D:\\a.pptx'),'pptx');assert.equal(detectKind('D:\\a.pdf'),'pdf');
});
