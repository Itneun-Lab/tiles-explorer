const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find,loadPure}=require('./helpers/hookFixture.cjs');
function setup(){
 let now=0,id=0,position=100,registrations=0;
 const timers=new Map(),events=new Map(),writes=[];
 const target={tagName:'DIV',closest:()=>null};
 const window={setTimeout(fn,delay){timers.set(++id,{at:now+delay,fn});return id;},clearTimeout:id=>timers.delete(id),addEventListener(){},removeEventListener(){}};
 const document={activeElement:target,addEventListener(type,fn){if(type==='keydown')registrations++;events.set(type,fn);},removeEventListener:type=>events.delete(type)};
 const media={duration:1000,seeking:false,readyState:0,paused:true,textTracks:[],play:async()=>{},pause(){},addEventListener(){},removeEventListener(){},get currentTime(){return position;},set currentTime(value){position=value;writes.push(value);media.seeking=true;}};
 const f=fixture('../../../library/video-lib/src/components/VideoPlayer.tsx',{
  '../../../document-view/popover':{openViewerPopover(){}},
  '../lib/seekController':loadPure('../../../library/video-lib/src/lib/seekController.ts'),
  '../lib/seekPreferences':loadPure('../../../library/video-lib/src/lib/seekPreferences.ts'),
  '@tauri-apps/api/core':{convertFileSrc:p=>p,invoke:async()=>null},
 },{window,document,Date:{now:()=>now},fetch:async()=>({ok:false}),URL,Blob,TextDecoder});
 const props={videos:[{path:'a.mp4',name:'a'}],index:0,active:true,autoFocus:false,autoPlay:false,onIndexChange(){},onBack(){}};
 let tree;
 const render=(next=props)=>{tree=f.render(next,node=>{node.props.ref.current={contains:el=>el===target,focus(){}};find(node,n=>n.type==='video').props.ref.current=media;});return tree;};
 render();
 const key=(key,repeat=false)=>events.get('keydown')({key,repeat,target,preventDefault(){}});
 const complete=()=>{media.seeking=false;find(tree,n=>n.type==='video').props.onSeeked();};
 const advance=delta=>{const end=now+delta;for(;;){const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>end)break;now=next[1].at;timers.delete(next[0]);next[1].fn();}now=end;};
 return {f,props,render,key,complete,advance,media,events,writes,get tree(){return tree;},get registrations(){return registrations;}};
}
test('actual player merges held-arrow input, displays the target, and does not re-register keys on time updates',()=>{
 const s=setup();s.key('ArrowRight');assert.deepEqual(s.writes,[105]);
 const count=s.registrations;
 for(let i=0;i<24;i++){s.advance(40);s.key('ArrowRight',true);s.render();find(s.tree,n=>n.type==='video').props.onTimeUpdate({currentTarget:s.media});s.render();}
 assert.equal(s.writes.length,1);assert.equal(s.registrations,count);
 s.events.get('keyup')({key:'ArrowRight'});s.complete();assert.deepEqual(s.writes,[105,225]);s.complete();s.f.unmount();
});
test('changing the interval updates arrow keys and buttons, while J/L retain ten-second movement',()=>{
 const s=setup();find(s.tree,n=>n.type==='select'&&n.props['aria-label']==='영상 이동 간격').props.onChange({target:{value:'30'}});s.render();
 s.key('ArrowRight');assert.equal(s.writes.at(-1),130);s.events.get('keyup')({key:'ArrowRight'});s.complete();
 const tree=s.render();find(tree,n=>n.type==='button'&&n.props.title==='30초 뒤로 (←)').props.onClick();s.complete();assert.equal(s.writes.at(-1),100);
 s.key('l');s.events.get('keyup')({key:'l'});s.complete();assert.equal(s.writes.at(-1),110);s.f.unmount();
});
test('hidden tabs and replacement files cancel pending keyboard seeks',()=>{
 for(const replacement of [false,true]){
  const s=setup();s.key('ArrowRight');s.key('ArrowRight',true);
  s.render(replacement?{...s.props,videos:[{path:'b.mp4',name:'b'}]}:{...s.props,active:false});
  s.complete();s.advance(500);assert.deepEqual(s.writes,[105]);s.f.unmount();
 }
});
test('progress dragging coalesces updates and finishes at the pointer release position',()=>{
 const s=setup();find(s.tree,n=>n.type==='video').props.onLoadedMetadata({currentTarget:s.media});s.render();
 const progress=find(s.tree,n=>n.props?.className==='vl-progress');progress.props.ref.current={getBoundingClientRect:()=>({left:0,width:100})};
 const pointer={setPointerCapture(){},hasPointerCapture:()=>true};
 progress.props.onPointerDown({button:0,pointerId:1,clientX:25,currentTarget:pointer});
 progress.props.onPointerMove({buttons:1,pointerId:1,clientX:50,currentTarget:pointer});progress.props.onPointerUp({button:0,pointerId:1,clientX:70,currentTarget:pointer});
 assert.deepEqual(s.writes,[250]);s.complete();assert.deepEqual(s.writes,[250,700]);s.complete();s.f.unmount();
});
test('progress controls ignore right-button gestures and pointer moves without capture',()=>{
 const s=setup();find(s.tree,n=>n.type==='video').props.onLoadedMetadata({currentTarget:s.media});s.render();
 const progress=find(s.tree,n=>n.props?.className==='vl-progress');progress.props.ref.current={getBoundingClientRect:()=>({left:0,width:100})};
 const pointer={hasPointerCapture:()=>false};
 progress.props.onPointerDown({button:2});progress.props.onPointerMove({buttons:2,currentTarget:pointer});
 progress.props.onPointerMove({buttons:1,currentTarget:pointer});progress.props.onPointerUp({button:2,currentTarget:pointer});
 assert.deepEqual(s.writes,[]);s.f.unmount();
});
