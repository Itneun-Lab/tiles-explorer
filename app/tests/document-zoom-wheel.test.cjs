const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {loadPure}=require('./helpers/hookFixture.cjs');
const {PageWheel,consumeDocumentZoom}=loadPure('../../../library/document-view/wheel.ts');

for(const [kind,viewer,max] of [['pdf','Pdf',4],['pptx','Pptx',300],['docx','Docx',3],['hwp','Hwp',3]]){
 function setup(){
  const filename=path.resolve(__dirname,`../../library/${kind}-lib/src/components/${viewer}Viewer.tsx`);
  const source=ts.createSourceFile(filename,fs.readFileSync(filename,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  let handler,manual;
  (function walk(node){if(ts.isVariableDeclaration(node)&&node.name.getText(source)==='onWheel')handler=node.initializer.getText(source);
   if(ts.isVariableDeclaration(node)&&node.name.getText(source)==='applyManualZoom')manual=node.initializer.arguments[0].getText(source);ts.forEachChild(node,walk);})(source);
  assert.ok(handler);
  let value=kind==='pptx'?100:1,now=0,turns=0,prevented=0,stopped=0,reservations=0;
  const fitModeRef={current:'page'},desiredZoomRef={current:value};
  const setValue=fn=>{value=typeof fn==='function'?fn(value):fn;};
  const onWheel=vm.runInNewContext(ts.transpileModule(`${manual ? 'const applyManualZoom = '+manual+';' : ''}\n(${handler})`,{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText,{
   consumeDocumentZoom,wheel:new PageWheel(),zoomWheel:new PageWheel(),performance:{now:()=>now},
   setFitMode:mode=>fitModeRef.current=mode,setZoom:setValue,setScale:setValue,fitModeRef,
   desiredZoomRef,applyZoom:next=>{fitModeRef.current=null;desiredZoomRef.current=value=Math.max(25,Math.min(300,Math.floor(next)));},
   navigation:{current:1,begin(){reservations++;return {page:1};}},pdfDocRef:{current:{numPages:5}},pageTotal:5,pageCount:5,slideCount:5,
   scaleRef:{get current(){return value;},set current(next){value=next;}},zoomRef:{get current(){return value;},set current(next){value=next;}},
   jumpTo:()=>turns++,goToPage:()=>turns++,
  });
  return {get value(){return value;},get turns(){return turns;},get prevented(){return prevented;},get stopped(){return stopped;},get reservations(){return reservations;},fitModeRef,
   wheel(deltaY,ctrlKey=true,deltaMode=0){now+=100;onWheel({deltaY,ctrlKey,deltaMode,preventDefault:()=>prevented++,stopPropagation:()=>stopped++});},
  };
 }
 test(`${viewer} Ctrl+wheel zooms the document, exits fit, respects limits and never turns pages`,()=>{
  const s=setup(),initial=s.value,step=kind==='pptx'?10:0.1;
  s.wheel(-120);assert.equal(s.value,initial+step);assert.equal(s.fitModeRef.current,null);
  if(kind!=='pptx')assert.equal(s.reservations,1,'reserve the current page before resizing');
  s.wheel(3,true,1);assert.equal(s.value,initial);
  s.wheel(0);assert.equal(s.value,initial);
  for(let i=0;i<80;i++)s.wheel(-120);assert.equal(s.value,max);
  const atLimit=s.reservations;s.wheel(-120);assert.equal(s.reservations,atLimit,'no abandoned navigation when already at zoom limit');
  for(let i=0;i<100;i++)s.wheel(120);assert.equal(s.value,kind==='pptx'?25:0.25);
  assert.equal(s.turns,0);assert.equal(s.prevented,s.stopped);
 });
 test(`${viewer} plain page-fit wheel still turns pages without changing zoom`,()=>{
  const s=setup(),initial=s.value;s.wheel(120,false);
  assert.equal(s.value,initial);assert.equal(s.turns,1);assert.equal(s.stopped,0);
 });
}
test('fine trackpad input accumulates and repeated events are limited before reaching the renderer',()=>{
 const wheel=new PageWheel();let prevented=0;
 const event={ctrlKey:true,deltaY:-8,deltaMode:0,preventDefault:()=>prevented++,stopPropagation(){}};
 assert.equal(consumeDocumentZoom(event,wheel,0),0);
 assert.equal(consumeDocumentZoom(event,wheel,5),0);
 assert.equal(consumeDocumentZoom(event,wheel,10),1);
 assert.equal(consumeDocumentZoom({...event,deltaY:-120},wheel,15),0);
 assert.equal(consumeDocumentZoom({...event,ctrlKey:false},wheel,20),null);
 assert.equal(consumeDocumentZoom({...event,deltaY:120},wheel,25),-1);
 assert.equal(prevented,5);
});
