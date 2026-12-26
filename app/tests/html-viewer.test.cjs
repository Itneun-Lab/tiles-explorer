const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const {fixture,find} = require('./helpers/hookFixture.cjs');
const htmlSource='<h1>한글 HTML</h1><script>document.body.dataset.ready="yes"</script>';
const DROP='tiles-html-viewer:file-drop';
function fakeWindow(){
  return Object.assign(new EventTarget(),{innerWidth:1000,innerHeight:800});
}
class FakeDataTransfer{constructor(){this.files=[];this.items={add:file=>this.files.push(file)};}}
class FakeDragEvent{constructor(type,init){Object.assign(this,{type},init);}}
/** The real htmlDocument module (constants and text helpers); its DOMParser step is replaced. */
function htmlDocumentModule(){
  const code=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../src/panes/viewers/htmlDocument.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
  const exports={};vm.runInNewContext(code,{exports,URL});return exports;
}
const doc=htmlDocumentModule();
const MB=1024*1024;
/** A stand-in for Tauri events: `emit` calls the listeners of an event name, `listening` counts them. */
function events(){
  const listeners=new Map();
  return {
    module:{listen:async(name,handler)=>{(listeners.get(name)??listeners.set(name,new Set()).get(name)).add(handler);return ()=>listeners.get(name).delete(handler);}},
    emit:(name,payload)=>[...(listeners.get(name)??[])].forEach(handler=>handler({payload})),
    listening:name=>listeners.get(name)?.size??0,
  };
}
function host(invoke,win=fakeWindow(),extra={},bus=events(),document={createHtmlDocument:content=>`safe:${content}`}) {
  return fixture('../../src/panes/viewers/HtmlViewer.tsx', {
    '@tauri-apps/api/core':{invoke},
    '@tauri-apps/api/event':bus.module,
    './htmlDocument':{...doc,...document},
    './htmlViewer.css':{},
  },{window:win,File,DataTransfer:FakeDataTransfer,DragEvent:FakeDragEvent,...extra});
}
/** An invoke that answers each command from `answers` (a value or a function of the arguments) and records it. */
function commands(answers,calls=[]){
  const invoke=async(command,args)=>{
    calls.push({command,args});
    if(!(command in answers))throw Error(`no ${command} here`);
    const answer=answers[command];
    return typeof answer==='function'?answer(args):answer;
  };
  return Object.assign(invoke,{calls});
}
const page=(content=htmlSource,encoding='utf-8')=>({content,truncated:false,encoding});
const dragEvent=(type,types,extra={})=>Object.assign(new Event(type),{dataTransfer:{types},relatedTarget:null,clientX:500,clientY:400},extra);
const button=(tree,label)=>find(tree,node=>node.type==='button'&&node.props.children===label);
const textOf=node=>typeof node==='string'||typeof node==='number'?String(node):Array.isArray(node)?node.map(textOf).join(''):node&&typeof node==='object'?textOf(node.props?.children):'';
const sourceView=tree=>find(tree,node=>node.props?.className==='html-viewer-source');
const sourceText=tree=>[].concat(sourceView(tree).props.children).map(chunk=>chunk.props.children).join('');

test('HTML preview checks the size, reads within the limit and isolates document scripts from the app origin', async()=>{
  const invoke=commands({html_file_size:120,read_text_file:page()});
  const h=host(invoke);
  h.render({path:'D:\\docs\\demo.html'});
  const tree=await h.settle(), frame=find(tree,node=>node.type==='iframe');
  assert.deepEqual(invoke.calls.slice(0,2).map(call=>call.command),['html_file_size','read_text_file']);
  assert.equal(invoke.calls[1].args.maxBytes,50*MB);
  assert.equal(frame.props.sandbox,'allow-scripts');assert.equal(frame.props.referrerPolicy,'no-referrer');
  assert.equal(frame.props.srcDoc,`safe:${htmlSource}`);
  button(tree,'소스').props.onClick();
  const source=await h.settle();
  assert.equal(sourceText(source),htmlSource);
  assert.equal(find(source,node=>node.props?.role==='note'),null,'a short source is shown whole');
  assert.equal(find(source,node=>node.type==='iframe'),null);
});

test('a file over 5MB waits for the user before it is read, and stays opened for refresh and the source view', async()=>{
  const invoke=commands({html_file_size:({path})=>path==='big.html'?6*MB:100,read_text_file:page(),open_item:undefined});
  const h=host(invoke);
  h.render({path:'big.html'});let tree=await h.settle();
  const gate=find(tree,node=>node.props?.className==='html-viewer-gate');
  assert.ok(gate,'the large file asks first');
  assert.match(textOf(gate),/6\.0MB/);
  assert.equal(invoke.calls.some(call=>call.command==='read_text_file'),false,'nothing is read before the user agrees');
  assert.equal(find(tree,node=>node.type==='iframe'),null);
  button(tree,'시스템 앱으로 열기').props.onClick();await h.settle();
  assert.deepEqual(invoke.calls.filter(call=>call.command==='open_item').map(call=>call.args.path),['big.html']);
  button(h.render(),'열기').props.onClick();tree=await h.settle();
  assert.equal(find(tree,node=>node.type==='iframe').props.srcDoc,`safe:${htmlSource}`);
  button(tree,'새로고침').props.onClick();tree=await h.settle();
  assert.ok(find(tree,node=>node.type==='iframe'),'refresh does not ask again');
  assert.equal(invoke.calls.filter(call=>call.command==='read_text_file').length,2);
  button(tree,'소스').props.onClick();tree=await h.settle();
  assert.equal(sourceText(tree),htmlSource);
  h.render({path:'small.html'});tree=await h.settle();
  assert.equal(find(tree,node=>node.props?.className==='html-viewer-gate'),null,'a small file opens directly');
  h.unmount();
});

test('a file over 50MB is never read and offers the system app', async()=>{
  const invoke=commands({html_file_size:51*MB,read_text_file:page(),open_item:undefined});
  const h=host(invoke);
  h.render({path:'huge.html'});const tree=await h.settle();
  const alert=find(tree,node=>node.props?.role==='alert');
  assert.match(textOf(alert),/50MB를 넘어/);
  assert.equal(invoke.calls.some(call=>call.command==='read_text_file'),false);
  assert.equal(find(tree,node=>node.type==='iframe'),null);
  button(tree,'시스템 앱으로 열기').props.onClick();await h.settle();
  assert.deepEqual(invoke.calls.filter(call=>call.command==='open_item').map(call=>call.args.path),['huge.html']);
  h.unmount();
});

test('without a file size the read text decides: small pages open, long ones still ask first', async()=>{
  const small=host(commands({read_text_file:page()}));
  small.render({path:'a.html'});
  assert.ok(find(await small.settle(),node=>node.type==='iframe'),'a host without html_file_size still shows small pages');
  small.unmount();
  const long='x'.repeat(5*MB+1);
  const h=host(commands({html_file_size:'not a number',read_text_file:page(long)}));
  h.render({path:'b.html'});let tree=await h.settle();
  assert.ok(find(tree,node=>node.props?.className==='html-viewer-gate'));
  assert.equal(find(tree,node=>node.type==='iframe'),null,'the long page is not built before the user agrees');
  button(tree,'열기').props.onClick();tree=await h.settle();
  assert.ok(find(tree,node=>node.type==='iframe'));
  h.unmount();
});

test('the source view of a long page shows its first part in blocks and says so', async()=>{
  const line='<tr><td>행</td><td>값</td></tr>\n';
  const long=line.repeat(Math.ceil((5*MB+200000)/line.length));
  const h=host(commands({html_file_size:7*MB,read_text_file:page(long)}));
  h.render({path:'long.html'});
  button(await h.settle(),'열기').props.onClick();
  button(await h.settle(),'소스').props.onClick();
  const tree=await h.settle();
  const shown=sourceText(tree);
  assert.ok(shown.length<=doc.HTML_SOURCE_MAX_CHARS&&shown.length>doc.HTML_SOURCE_MAX_CHARS-line.length);
  assert.ok(long.startsWith(shown)&&shown.endsWith('\n'),'cut after a whole line');
  assert.match(textOf(find(tree,node=>node.props?.role==='note')),/앞부분/);
  const blocks=[].concat(sourceView(tree).props.children);
  assert.ok(blocks.length>50,'many blocks, each laid out only near the viewport');
  assert.deepEqual(blocks.slice(0,3).map(block=>block.props['data-start']),[0,blocks[0].props.children.length,blocks[0].props.children.length+blocks[1].props.children.length]);
  assert.match(blocks[0].props.style.containIntrinsicSize,/^auto \d+px$/);
  h.unmount();
});

test('source text splits into blocks at line ends, never inside a surrogate pair, and the first part stops at a line', ()=>{
  const text='ab\ncd\n'+'x'.repeat(10)+'😀'+'y'.repeat(5);
  const chunks=doc.sourceChunks(text,8,4);
  assert.equal(chunks.map(c=>c.text).join(''),text,'nothing lost or doubled');
  for(const c of chunks)assert.equal(c.text,text.slice(c.start,c.start+c.text.length));
  assert.equal(chunks[0].text,'ab\ncd\n','cut after the last line break in reach');
  for(const c of chunks){const last=c.text.charCodeAt(c.text.length-1);assert.ok(!(last>=0xd800&&last<=0xdbff),'no split surrogate pair');}
  assert.equal(doc.sourceChunks('z'.repeat(9),100,4)[0].lines,3,'one long line counts its wrapped lines');
  const preview=doc.sourcePreview('1234\n5678\n90',7);
  assert.deepEqual({...preview},{text:'1234\n',truncated:true});
  assert.deepEqual({...doc.sourcePreview('short',7)},{text:'short',truncated:false});
});

test('copying from the source view copies the source exactly, also across a block boundary inside a line', ()=>{
  const text='<p>first line</p>\n'+'a'.repeat(30)+'b'.repeat(30);
  const chunks=doc.sourceChunks(text,40);
  assert.ok(chunks.length>=3,'the long line is split across blocks');
  const nodes=[];
  const root={nodeType:1,children:[],contains:node=>node===root||nodes.includes(node)};
  for(const c of chunks){
    const block={nodeType:1,dataset:{start:String(c.start)},textContent:c.text,parentElement:root};
    const textNode={nodeType:3,parentElement:block,textContent:c.text};
    root.children.push(block);nodes.push(block,textNode);
  }
  const textOf=i=>nodes[i*2+1];
  const range=(startContainer,startOffset,endContainer,endOffset,intersects=true)=>({startContainer,startOffset,endContainer,endOffset,intersectsNode:()=>intersects});
  assert.equal(doc.selectedSource(root,range(root,0,root,root.children.length),text),text,'select all');
  const last=chunks.length-1;
  const from=chunks[1].start+5,to=chunks[last].start+3;
  assert.equal(doc.selectedSource(root,range(textOf(1),5,textOf(last),3),text),text.slice(from,to),'mid-block to mid-block, no added line break');
  assert.equal(doc.selectedSource(root,range(root.children[0],1,root.children[2],0),text),text.slice(chunks[1].start,chunks[2].start),'block boundaries');
  const toolbar={nodeType:1};
  assert.equal(doc.selectedSource(root,range(toolbar,0,textOf(1),2),text),text.slice(0,chunks[1].start+2),'a start outside the view is clamped');
  assert.equal(doc.selectedSource(root,range(toolbar,0,toolbar,1,false),text),null,'a selection elsewhere keeps the default copy');
});

test('Ctrl+A in the source marks it whole without a browser selection; copy and Ctrl+C give all of it', async()=>{
  const text='<p>줄</p>\n'.repeat(20);
  const win=fakeWindow();let removed=0;
  win.getSelection=()=>({removeAllRanges(){removed++;},rangeCount:0,isCollapsed:true});
  const written=[];
  const h=host(commands({html_file_size:100,read_text_file:page(text)}),win,{navigator:{clipboard:{writeText:async value=>{written.push(value);}}}});
  h.render({path:'a.html'});
  button(await h.settle(),'소스').props.onClick();
  let tree=await h.settle();
  const key=(k,extra={})=>({key:k,ctrlKey:true,metaKey:false,shiftKey:false,altKey:false,...extra,prevented:false,preventDefault(){this.prevented=true;}});
  const selected=()=>sourceView(tree).props['data-all-selected']===true;
  const selectAll=async()=>{const ev=key('a');sourceView(tree).props.onKeyDown(ev);tree=await h.settle();return ev;};
  assert.equal(selected(),false);
  const notYet=key('c');sourceView(tree).props.onKeyDown(notYet);
  assert.equal(notYet.prevented,false,'without select-all Ctrl+C is the browser copy of the selection');
  const ev=await selectAll();
  assert.ok(ev.prevented&&removed===1&&selected(),'marked whole, the browser selection cleared');
  const data={},copy={clipboardData:{setData:(type,value)=>{data[type]=value;}},prevented:false,preventDefault(){this.prevented=true;}};
  sourceView(tree).props.onCopy(copy);
  assert.ok(copy.prevented);assert.equal(data['text/plain'],text);
  for(const k of ['c','Insert']){const press=key(k);sourceView(tree).props.onKeyDown(press);assert.ok(press.prevented,k);}
  await h.settle();
  assert.deepEqual(written,[text,text]);
  const blur=focused=>{sourceView(tree).props.onBlur({currentTarget:{ownerDocument:{hasFocus:()=>focused}}});};
  blur(false);tree=await h.settle();
  assert.ok(selected(),'switching to another window keeps it');
  blur(true);tree=await h.settle();
  assert.equal(selected(),false,'moving elsewhere in the app drops it');
  await selectAll();
  // The view: 600x400 inside, a 10px scrollbar at the right, at (100,50) with no border.
  const view={getBoundingClientRect:()=>({left:100,top:50,width:610,height:410}),offsetWidth:610,offsetHeight:410,clientLeft:0,clientTop:0,clientWidth:600,clientHeight:400};
  const press=(extra,target=view)=>{sourceView(tree).props.onMouseDown({button:0,currentTarget:target,target,clientX:300,clientY:200,...extra});};
  press({clientX:100+605});tree=await h.settle();
  assert.ok(selected(),'a press on the scrollbar keeps it');
  // The app zooms its whole UI: the pointer and the box are on screen, clientWidth is not.
  const zoomed=zoom=>({...view,getBoundingClientRect:()=>({left:100,top:50,width:610*zoom,height:410*zoom})});
  press({clientX:100+605*.85},zoomed(.85));tree=await h.settle();
  assert.ok(selected(),'a press on the scrollbar keeps it at 85 percent');
  press({clientX:100+300*1.25,clientY:50+405*1.25},zoomed(1.25));tree=await h.settle();
  assert.ok(selected(),'and on the bottom scrollbar at 125 percent');
  press({clientX:100+550*1.25,clientY:50+100*1.25},zoomed(1.25));tree=await h.settle();
  assert.equal(selected(),false,'a press in the text near the right edge at 125 percent drops it');
  await selectAll();
  press({button:2,target:{}});tree=await h.settle();
  assert.ok(selected(),'a right press keeps it');
  press({target:{}});tree=await h.settle();
  assert.equal(selected(),false,'a left press in the text starts a normal selection');
  await selectAll();press({});tree=await h.settle();
  assert.equal(selected(),false,'a left press in the padding too');
  await selectAll();
  button(tree,'미리보기').props.onClick();await h.settle();
  button(h.render(),'소스').props.onClick();tree=await h.settle();
  assert.equal(selected(),false,'a rebuilt source starts unselected');
  const shifted=key('a',{shiftKey:true});sourceView(tree).props.onKeyDown(shifted);
  assert.equal(shifted.prevented,false);
  h.unmount();
});

test('switching HTML paths rejects a late older read and never shows old HTML for a new path', async()=>{
  let finish;
  const old=new Promise(resolve=>{finish=resolve;});
  const h=host(commands({html_file_size:100,read_text_file:args=>args.path==='old.html'?old:page('new')}));
  h.render({path:'old.html'});h.render({path:'new.html'});await h.settle();
  finish({content:'old',truncated:false,encoding:'utf-8'});
  assert.equal(find(await h.settle(),node=>node.type==='iframe').props.srcDoc,'safe:new');
  h.render({path:'third.html'},tree=>assert.equal(find(tree,node=>node.type==='iframe'),null));
  h.unmount();
});

test('HTML that grew past the limit after the size check is not executed, and retry rereads the file', async()=>{
  let reads=0;
  const h=host(commands({html_file_size:100,read_text_file:()=>({content:htmlSource,truncated:++reads===1,encoding:'cp949'})}));
  h.render({path:'large.html'});let tree=await h.settle();
  assert.ok(find(tree,node=>node.props?.role==='alert'));assert.equal(find(tree,node=>node.type==='iframe'),null);
  // The size checked before the read is out of date: show no size rather than a wrong one.
  assert.equal(JSON.stringify(find(tree,node=>node.props?.role==='alert')).includes('MB)'),false);
  button(tree,'다시 시도').props.onClick();tree=await h.settle();
  assert.equal(reads,2);assert.ok(find(tree,node=>node.type==='iframe'));
  assert.ok(find(tree,node=>node.type==='span'&&node.props.children==='cp949'));
});

test('the preview takes its file base only from the loopback file server; without it the page shows without its files and says why', async()=>{
  const server='http://127.0.0.1:5555/'+'0123456789abcdef'.repeat(2)+'/docs/';
  for(const [answer,expected] of [[server,server],['https://evil.example/',null],['http://127.0.0.1:5555/short/',null],[undefined,null],[Error('bind failed'),null]]){
    const bases=[];
    const invoke=commands({html_file_size:100,read_text_file:page(),html_blocked_files:{files:[],pages:[],more:false},html_resource_base:()=>{if(answer instanceof Error)throw answer;return answer;}});
    const h=host(invoke,fakeWindow(),{},events(),{createHtmlDocument:(content,base)=>{bases.push(base);return 'safe';}});
    h.render({path:'D:\\docs\\demo.html'});const tree=await h.settle();
    assert.deepEqual(bases,[expected],String(answer));
    const frame=find(tree,node=>node.type==='iframe');
    const note=find(tree,node=>node.props?.['data-blocked']==='base');
    if(expected){
      assert.equal(note,null);
      assert.equal(frame.props.name,'tiles-html-preview:'+'0123456789abcdef'.repeat(2),'the frame carries its page token, so the app keeps it on that page');
    }else{
      assert.match(textOf(note),/본문만 보여 줍니다/,String(answer));
      if(answer instanceof Error)assert.match(textOf(note),/bind failed/);
      assert.equal(frame.props.name,'tiles-html-preview','a frame without a server page is still a preview frame');
      assert.equal(invoke.calls.some(call=>call.command==='html_blocked_files'),false);
    }
    h.unmount();
  }
});

test('the preview says which files outside its folder, moves and plain-http pictures were kept out, for this load only', async()=>{
  const token='ab'.repeat(16),win=fakeWindow(),bus=events();
  let server={files:[],pages:[],more:false};
  const invoke=commands({html_file_size:100,read_text_file:page(),html_resource_base:`http://127.0.0.1:5555/${token}/docs/`,html_blocked_files:()=>server});
  const h=host(invoke,win,{},bus);
  h.render({path:'D:\\docs\\demo.html'});let tree=await h.settle();
  const note=key=>find(h.render(),node=>node.props?.['data-blocked']===key);
  assert.equal(note('files'),null,'nothing blocked, nothing said');
  assert.equal(bus.listening('html-preview-blocked'),1);
  assert.ok(invoke.calls.some(call=>call.command==='html_blocked_files'&&call.args.token===token));
  server={files:['../css/site.css','../../logo.png'],pages:['http://asset.localhost/C%3A%5Cx.html'],more:false};
  bus.emit('html-preview-blocked','cd'.repeat(16));await h.settle();
  assert.equal(note('files'),null,'another page\'s refusals are not this one\'s');
  bus.emit('html-preview-blocked',token);await h.settle();
  assert.match(textOf(note('files')),/폴더 밖의 파일이라 막았습니다: \.\.\/css\/site\.css, \.\.\/\.\.\/logo\.png\. 미리보기는 그 폴더와 하위 폴더의 파일만 엽니다/);
  assert.match(textOf(note('pages')),/이동하려는 것을 막았습니다: http:\/\/asset\.localhost/);
  assert.equal(note('files').props.role,'status');
  // The frame reports plain-http pictures its policy refused; only its own frame, each once.
  const contentWindow={};
  find(h.render(),node=>node.type==='iframe').props.ref.current={contentWindow};
  const message=(source,data)=>win.dispatchEvent(Object.assign(new Event('message'),{source,data}));
  message({},{type:'tiles-html-viewer:blocked-picture',url:'http://other.example/a.png'});
  message(contentWindow,{type:'tiles-html-viewer:blocked-picture',url:'http://example.com/a.png'});
  message(contentWindow,{type:'tiles-html-viewer:blocked-picture',url:'http://example.com/a.png'});
  message(contentWindow,{type:'tiles-html-viewer:blocked-picture',url:42});
  await h.settle();
  assert.equal(textOf(note('pictures')),'암호화되지 않은 주소(http)의 그림이라 막았습니다: http://example.com/a.png');
  for(let n=0;n<30;n++)message(contentWindow,{type:'tiles-html-viewer:blocked-picture',url:`http://example.com/${n}.png`});
  await h.settle();
  assert.match(textOf(note('pictures')),/외 17개 넘게$/,'at most 20 are kept');
  assert.equal(note('pictures').props.title.split('\n').length,20,'the whole list is in the tooltip');
  server={files:Array.from({length:20},(_,n)=>`../${n}.css`),pages:[],more:true};
  find(h.render(),node=>node.type==='iframe').props.onLoad();await h.settle();
  assert.match(textOf(note('files')),/외 17개 넘게\./,'the frame load reads the list again');
  // A refresh is a new load: what an earlier load was refused is not repeated.
  server={files:[],pages:[],more:false};
  button(h.render(),'새로고침').props.onClick();await h.settle();
  assert.equal(note('files'),null);assert.equal(note('pictures'),null);
  h.unmount();
  assert.equal(bus.listening('html-preview-blocked'),0,'closing the viewer stops listening');
});

test('a file drag lets the drop fall through the preview frame to the pane, then restores it',async()=>{
  const win=fakeWindow();
  const h=host(commands({html_file_size:100,read_text_file:page()}),win);
  h.render({path:'D:\\docs\\demo.html'});
  const frame=()=>find(h.render(),node=>node.type==='iframe');
  await h.settle();
  assert.equal(frame().props.style,undefined,'preview is interactive by default');
  // A non-file drag (e.g. a tab or selected text) must not disable the preview.
  win.dispatchEvent(dragEvent('dragenter',['application/x-tiles-tab']));await h.settle();
  assert.equal(frame().props.style,undefined);
  // An internal path drag entering the window disables pointer events on the frame.
  win.dispatchEvent(dragEvent('dragenter',['application/x-tiles-paths']));await h.settle();
  assert.equal(frame().props.style?.pointerEvents,'none');
  // Moving between children (dragleave inside the window) keeps it disabled.
  win.dispatchEvent(dragEvent('dragleave',['Files']));await h.settle();
  assert.equal(frame().props.style?.pointerEvents,'none');
  win.dispatchEvent(dragEvent('drop',['application/x-tiles-paths']));await h.settle();
  assert.equal(frame().props.style,undefined,'drop restores the preview');
  // A drag leaving the window also restores it.
  win.dispatchEvent(dragEvent('dragenter',['Files']));await h.settle();
  win.dispatchEvent(dragEvent('dragleave',['Files'],{clientX:0,clientY:0}));await h.settle();
  assert.equal(frame().props.style,undefined,'leaving the window restores the preview');
  h.unmount();
});

test('Files dropped inside the frame are replayed as a drop on the viewer, and only real Files from its own frame',async()=>{
  const win=fakeWindow();
  const h=host(commands({html_file_size:100,read_text_file:page()}),win);
  const tree=await (h.render({path:'D:\\docs\\demo.html'}),h.settle());
  const contentWindow={},dispatched=[];
  find(tree,node=>node.type==='iframe').props.ref.current={contentWindow};
  find(tree,node=>node.type==='div'&&node.props.className==='html-viewer').props.ref.current={dispatchEvent:event=>dispatched.push(event)};
  const file=new File(['# dropped'],'dropped.md');
  const message=(source,data)=>win.dispatchEvent(Object.assign(new Event('message'),{source,data}));
  message({},{type:DROP,files:[file]});
  assert.equal(dispatched.length,0,'messages from another window are ignored');
  message(contentWindow,{type:DROP,files:['D:\\secret.txt']});
  assert.equal(dispatched.length,0,'page scripts cannot request an arbitrary path');
  message(contentWindow,{type:DROP,files:[]});
  assert.equal(dispatched.length,0,'an empty drop does nothing');
  message(contentWindow,{type:DROP,files:[file]});
  assert.equal(dispatched.length,1);
  assert.equal(dispatched[0].type,'drop');assert.equal(dispatched[0].bubbles,true);
  assert.deepEqual(dispatched[0].dataTransfer.files,[file]);
  h.unmount();
});

test('the preview document accepts file drags and forwards dropped Files before page scripts run',()=>{
  const code=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../src/panes/viewers/htmlDocument.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
  const exports={};vm.runInNewContext(code,{exports,URL});
  const script=exports.HTML_DRAG_BRIDGE;
  assert.ok(script.includes(exports.HTML_DROP_SIGNAL),'bridge script carries the drop signal');
  const handlers={},posted=[];
  vm.runInNewContext(script,{addEventListener:(type,fn,capture)=>{assert.equal(capture,true);handlers[type]=fn;},parent:{postMessage:(data,origin)=>posted.push({data,origin})}});
  const event=(types,files=[])=>{const e={dataTransfer:{types,files,dropEffect:'none'},prevented:false,stopped:false};e.preventDefault=()=>{e.prevented=true;};e.stopPropagation=()=>{e.stopped=true;};return e;};
  const text=event(['text/plain']);handlers.dragover(text);handlers.drop(text);
  assert.equal(text.prevented,false,'non-file drags keep the page behavior');assert.equal(posted.length,0);
  const over=event(['Files']);handlers.dragover(over);
  assert.equal(over.prevented,true,'file drags are accepted so the drop fires');assert.equal(over.dataTransfer.dropEffect,'copy');
  const file={name:'a.md'},drop=event(['Files'],[file]);handlers.drop(drop);
  assert.ok(drop.prevented&&drop.stopped,'the page never handles or navigates to the dropped file');
  assert.equal(posted.length,1);assert.equal(posted[0].data.type,exports.HTML_DROP_SIGNAL);
  assert.equal(posted[0].data.files[0],file);
  handlers.securitypolicyviolation({effectiveDirective:'img-src',blockedURI:'http://example.com/a.png'});
  handlers.securitypolicyviolation({effectiveDirective:'img-src',blockedURI:'https://example.com/b.png'});
  handlers.securitypolicyviolation({effectiveDirective:'script-src',blockedURI:'http://example.com/c.js'});
  handlers.securitypolicyviolation({effectiveDirective:'img-src',blockedURI:'http://example.com/'+'x'.repeat(400)});
  assert.deepEqual(posted.slice(1).map(p=>[p.data.type,p.data.url.length]),[[exports.HTML_BLOCKED_SIGNAL,24],[exports.HTML_BLOCKED_SIGNAL,300]],'only plain-http pictures are reported, cut to 300 characters');
});

test('the preview policy allows only the loopback file server of the PC, and the server sends the same one', ()=>{
  const policy=doc.htmlPolicy('http://127.0.0.1:5555');
  const directives=Object.fromEntries(policy.split('; ').map(directive=>{const [name,...values]=directive.split(' ');return [name,values];}));
  for(const [name,values] of Object.entries(directives)){
    assert.ok(!values.some(value=>/asset|thumb|media|localhost/.test(value)),`${name}: no app protocol reaches the page (${values})`);
    assert.ok(!values.includes('http:'),`${name}: no plain-http host (asset://, thumb:// are http hosts)`);
  }
  assert.deepEqual(directives['img-src'],['data:','blob:','https:','http://127.0.0.1:5555']);
  assert.deepEqual(directives['connect-src'],["'none'"]);assert.deepEqual(directives['frame-src'],["'none'"]);
  assert.equal(doc.htmlPolicy('').includes('127.0.0.1'),false);
  assert.ok(doc.htmlPolicy('').endsWith("base-uri 'none'"));
  const rust=fs.readFileSync(path.resolve(__dirname,'../src-tauri/src/html_server.rs'),'utf8').match(/const PAGE_POLICY: &str = "([^"]+)";/);
  assert.ok(rust,'html_server.rs has PAGE_POLICY');
  assert.equal(rust[1],doc.htmlPolicy('{local}'),'documents the frame moves to get the policy of the page itself');
});

test('HTML and HTM are routed to the HTML viewer instead of raw text',()=>{
  const source=ts.createSourceFile('ViewPane.tsx',fs.readFileSync(path.resolve(__dirname,'../src/panes/ViewPane.tsx'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const functions=[];
  source.forEachChild(node=>{if(ts.isFunctionDeclaration(node)&&['fileExt','detectKind'].includes(node.name?.text))functions.push(node.getText(source));});
  const exports={};
  const code=ts.transpileModule(functions.join('\n')+'\nexports.detectKind=detectKind;', {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
  vm.runInNewContext(code,{exports,IMAGE_EXTS:new Set(),VIDEO_EXTS:new Set()});
  for(const file of ['D:\\demo.html','D:/문서/DEMO.HTM'])assert.equal(exports.detectKind(file),'html');
});
