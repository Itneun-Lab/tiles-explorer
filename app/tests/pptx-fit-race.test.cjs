const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture,find,loadWith}=require('./helpers/hookFixture.cjs');
test('a queued resize callback from width fit cannot replace a newer page-fit choice',async()=>{
 const observers=[];
 class Navigation {
  current=0;
  reset(){} invalidate(){} setCount(){} observe(){}
  begin(){return {};}
  run(){return Promise.resolve();}
 }
 const viewer={slideCount:4,slideWidth:800,slideHeight:600,destroy(){}};
 const body={clientWidth:700,clientHeight:450,addEventListener(){},removeEventListener(){}};
 const host={clientWidth:650,replaceChildren(){},querySelectorAll(){return [];}};
 const f=fixture('../../../library/pptx-lib/src/components/PptxViewer.tsx',{
  '../../../document-view/pageField':load('pageField'),
  '../../../document-view/keyboard':{focusDocumentViewer(){},navigateDocumentKey(){}},
  '../../../document-view/wheel':{PageWheel:class{}},
  '../../../document-view/controller':{DocumentNavigation:Navigation},
  '../../../document-view/navigation':{scrollPageIntoView(){},visiblePageIndex(){return -1;}},
  '../../../document-view/largeDocument':{largePptx:()=>null},
  '@tauri-apps/api/core':{convertFileSrc:p=>p},
  '@aiden0z/pptx-renderer':{PptxViewer:{open:async()=>viewer},RECOMMENDED_ZIP_LIMITS:{}},
  '../../../file-domain/fileBytes':loadWith('../../../library/file-domain/fileBytes.ts',{fetch:async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(0)})}),
 },{
  fetch:async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(0)}),AbortController,
  document:{createElement:()=>({style:{}})},
  getComputedStyle:()=>({paddingLeft:'8',paddingRight:'8',paddingTop:'8',paddingBottom:'8'}),
  ResizeObserver:class{constructor(fn){this.callback=fn;observers.push(this);}observe(){}disconnect(){}},
 });
 const attach=tree=>{
  find(tree,n=>n.props?.className==='px-body').props.ref.current=body;
  find(tree,n=>n.props?.className==='px-host').props.ref.current=host;
 };
 f.render({initialFile:'test.pptx'},attach);await f.settle();
 let tree=f.render({initialFile:'test.pptx'},attach);
 const staleResize=observers[0].callback;
 find(tree,n=>n.type==='button'&&n.props.title==='한 페이지 전체가 화면에 가득 차게').props.onClick();
 // ResizeObserver deliveries may already be queued before React effect cleanup.
 staleResize();
 tree=f.render({initialFile:'test.pptx'},attach);
 assert.equal(find(tree,n=>n.type==='button'&&n.props.title==='한 페이지 전체가 화면에 가득 차게').props['aria-pressed'],true);
 const stalePageResize=observers[observers.length-1].callback;
 find(tree,n=>n.type==='button'&&n.props.title==='축소').props.onClick();
 stalePageResize();
 tree=f.render({initialFile:'test.pptx'},attach);
 assert.equal(find(tree,n=>n.type==='select'&&n.props['aria-label']==='문서 맞춤').props.value,'manual');
 f.unmount();
});
function load(name){return require('./helpers/hookFixture.cjs').loadPure('../../../library/document-view/'+name+'.ts');}
