const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find}=require('./helpers/hookFixture.cjs');
const ready={id:7,root:'D:\\fixtures',recursive:false,phase:'ready',photos:2,videos:1,total:3,processed:0,generated:0,reused:0,skipped:0,failed:0,estimatedBytes:393216,current:'',warning:null,errors:[]};
function setup(){
 const calls=[];let status=null,timer,checkReply=ready,refreshes=0;
 const f=fixture('../../src/components/ThumbnailBatchPanel.tsx',{
  '../../../library/file-domain/thumbnailRefresh':{refreshThumbnails:()=>refreshes++},
  '@tauri-apps/plugin-dialog':{open:async()=>null},
  '@tauri-apps/api/core':{invoke:async(command,args)=>{
   calls.push({command,args});
   if(command==='thumbnail_batch_status')return status;
   if(command==='check_thumbnail_batch')return await checkReply;
   if(command==='generate_thumbnail_batch')return;
   if(command==='cancel_thumbnail_batch')return;
   throw Error(command);
  }},
 },{setTimeout:fn=>{timer=fn;return 1;},clearTimeout:()=>{timer=null;}});
 const button=(tree,label)=>find(tree,n=>n.type==='button'&&n.props.children===label);
 const props={active:true,onBusyChange:()=>{}};
 return {f,calls,button,props,refreshes:()=>refreshes,setReply:value=>{checkReply=value;},
  async open(){f.render(props);return await f.settle();},
  async path(tree){find(tree,n=>n.props?.id==='thumbnail-folder').props.onChange({target:{value:ready.root}});return await f.settle();},
  async poll(value){status=value;await timer();return await f.settle();}};
}
test('folder review defaults to non-recursive and requires a separate explicit generation click',async()=>{
 const s=setup();let tree=await s.open();assert.deepEqual(s.calls.map(x=>x.command),['thumbnail_batch_status']);
 assert.equal(find(tree,n=>n.props?.type==='checkbox').props.checked,false);
 tree=await s.path(tree);s.button(tree,'대상 확인').props.onClick();tree=await s.f.settle();
 assert.equal(s.calls.find(x=>x.command==='check_thumbnail_batch').args.recursive,false);
 assert.equal(s.calls.some(x=>x.command==='generate_thumbnail_batch'),false);
 assert.equal(s.button(tree,'확인한 대상 생성').props.disabled,false);
 s.button(tree,'확인한 대상 생성').props.onClick();await s.f.settle();
 assert.equal(s.calls.find(x=>x.command==='generate_thumbnail_batch').args.id,7);
 await s.poll({...ready,phase:'completed',processed:3,generated:3});assert.equal(s.refreshes(),1);
 await s.poll({...ready,phase:'completed',processed:3,generated:3});assert.equal(s.refreshes(),1);
 s.f.unmount();
});
test('changing scope invalidates approval and capacity warnings cannot start generation',async()=>{
 const s=setup();let tree=await s.open();tree=await s.path(tree);
 s.button(tree,'대상 확인').props.onClick();tree=await s.f.settle();
 find(tree,n=>n.props?.type==='checkbox').props.onChange({target:{checked:true}});tree=await s.f.settle();
 assert.equal(s.button(tree,'확인한 대상 생성').props.disabled,true);
 s.setReply({...ready,phase:'blocked',warning:'용량 부족'});s.button(tree,'대상 확인').props.onClick();tree=await s.f.settle();
 assert.equal(s.button(tree,'확인한 대상 생성').props.disabled,true);
 assert.equal(find(tree,n=>n.props?.role==='alert').props.children,'용량 부족');
 assert.equal(s.calls.some(x=>x.command==='generate_thumbnail_batch'||x.command.startsWith('clear_')),false);
 s.f.unmount();
});
test('closing settings cancels both an approved review and a late check response',async()=>{
 const s=setup();let tree=await s.open();tree=await s.path(tree);
 s.button(tree,'대상 확인').props.onClick();await s.f.settle();s.f.unmount();
 assert.equal(s.calls.filter(x=>x.command==='cancel_thumbnail_batch').length,1);
 const late=setup();tree=await late.open();tree=await late.path(tree);
 let resolve;late.setReply(new Promise(done=>resolve=done));late.button(tree,'대상 확인').props.onClick();await late.f.settle();
 late.f.unmount();resolve(ready);await late.f.settle();
 assert.equal(late.calls.find(x=>x.command==='cancel_thumbnail_batch').args.id,7);
 assert.equal(late.calls.some(x=>x.command==='generate_thumbnail_batch'),false);
});

test('leaving cache settings during a pending review does not leave its controls locked on return',async()=>{
 const s=setup();let tree=await s.open();tree=await s.path(tree);
 let resolve;s.setReply(new Promise(done=>resolve=done));s.button(tree,'대상 확인').props.onClick();await s.f.settle();
 s.f.render({...s.props,active:false});await s.f.settle();resolve(ready);await s.f.settle();
 s.f.render(s.props);tree=await s.f.settle();
 assert.equal(find(tree,n=>n.props?.id==='thumbnail-folder').props.disabled,false);
 assert.equal(s.button(tree,'대상 확인').props.disabled,false);
 assert.ok(s.calls.some(call=>call.command==='cancel_thumbnail_batch'&&call.args.id===ready.id));s.f.unmount();
});

test('a stale review response cannot unlock a newer pending review after a settings-tab switch',async()=>{
 const s=setup();let tree=await s.open();tree=await s.path(tree);
 let first,second;s.setReply(new Promise(done=>first=done));s.button(tree,'대상 확인').props.onClick();await s.f.settle();
 s.f.render({...s.props,active:false});await s.f.settle();s.f.render(s.props);tree=await s.f.settle();
 s.setReply(new Promise(done=>second=done));s.button(tree,'대상 확인').props.onClick();await s.f.settle();
 first(ready);tree=await s.f.settle();assert.equal(find(tree,n=>n.props?.id==='thumbnail-folder').props.disabled,true);
 second({...ready,id:8});tree=await s.f.settle();assert.equal(find(tree,n=>n.props?.id==='thumbnail-folder').props.disabled,false);s.f.unmount();
});
