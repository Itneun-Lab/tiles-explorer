const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find}=require('./helpers/hookFixture.cjs');
const stats={photo:{bytes:100,files:1,maxBytes:8*1024**3},video:{bytes:200,files:1,maxBytes:8*1024**3},freeBytes:1024**3,settings:{photoGb:8,videoGb:8,keepDays:90}};
function setup(){
 const calls=[];let failure=null;let current=structuredClone(stats);
 const f=fixture('../../src/components/MediaCachePanel.tsx',{
  './ThumbnailBatchPanel':{default:'thumbnail-batch'},
  '@tauri-apps/api/core':{invoke:async(command,args)=>{
   calls.push({command,args});
   if(failure===command)throw Error('simulated cache error');
   if(command==='media_cache_stats')return current;
   if(command==='set_media_cache_settings'){current={...current,settings:args.settings,photo:{...current.photo,maxBytes:args.settings.photoGb*1024**3},video:{...current.video,maxBytes:args.settings.videoGb*1024**3}};return args.settings;}
   if(command==='clear_media_thumbnail_cache')return 1;
   throw Error('Unexpected native action: '+command);
  }},
 });
 const button=(tree,text)=>find(tree,n=>n.type==='button'&&n.props.children===text);
 return {f,calls,button,fail:command=>{failure=command;}};
}
test('cache settings query cache usage once without source-folder input, generation or polling',async()=>{
 const s=setup();s.f.render({active:false});await s.f.settle();assert.equal(s.calls.length,0);
 s.f.render({active:true});let tree=await s.f.settle();s.f.render();await s.f.settle();
 assert.deepEqual(s.calls.map(c=>c.command),['media_cache_stats']);
 assert.equal(find(tree,n=>n.type==='input'||n.type==='progress'),null);
 assert.equal(s.button(tree,'캐시 생성'),null);assert.equal(s.button(tree,'폴더 선택'),null);
 s.f.unmount();
});

test('cache budgets and retention save independently without clearing or generating media',async()=>{
 const s=setup();s.f.render({active:true});let tree=await s.f.settle();
 const select=(tree,label)=>find(tree,n=>n.type==='select'&&n.props['aria-label']===label);
 select(tree,'사진 캐시 최대 용량').props.onChange({target:{value:'16'}});tree=await s.f.settle();
 select(tree,'영상 캐시 최대 용량').props.onChange({target:{value:'32'}});tree=await s.f.settle();
 select(tree,'캐시 보관 기간').props.onChange({target:{value:'0'}});tree=await s.f.settle();
 assert.equal(s.button(tree,'캐시 설정 저장').props.disabled,false);
 s.button(tree,'캐시 설정 저장').props.onClick();tree=await s.f.settle();
 assert.deepEqual(JSON.parse(JSON.stringify(s.calls.find(c=>c.command==='set_media_cache_settings').args)),{settings:{photoGb:16,videoGb:32,keepDays:0}});
 assert.equal(select(tree,'사진 캐시 최대 용량').props.value,16);
 assert.equal(s.button(tree,'캐시 설정 저장').props.disabled,true);
 assert.equal(find(tree,n=>n.props?.role==='status').props.children,'캐시 설정을 저장했습니다.');
 assert.ok(s.calls.every(c=>['media_cache_stats','set_media_cache_settings'].includes(c.command)));s.f.unmount();
});

test('failed cache policy save preserves draft for retry and active batch disables policy changes',async()=>{
 const s=setup();s.f.render({active:true});let tree=await s.f.settle();
 find(tree,n=>n.type==='select'&&n.props['aria-label']==='사진 캐시 최대 용량').props.onChange({target:{value:'4'}});tree=await s.f.settle();
 s.fail('set_media_cache_settings');s.button(tree,'캐시 설정 저장').props.onClick();tree=await s.f.settle();
 assert.match(find(tree,n=>n.props?.role==='alert').props.children,/simulated/);
 assert.equal(s.button(tree,'캐시 설정 저장').props.disabled,false);
 find(tree,n=>n.type==='thumbnail-batch').props.onBusyChange(true);tree=await s.f.settle();
 assert.equal(s.button(tree,'캐시 설정 저장').props.disabled,true);
 assert.equal(find(tree,n=>n.type==='select').props.disabled,true);s.f.unmount();
});
test('cache clearing remains per kind, surfaces failures and never scans source folders',async()=>{
 const s=setup();s.f.render({active:true});let tree=await s.f.settle();
 s.button(tree,'영상 캐시 비우기').props.onClick();tree=await s.f.settle();
 assert.equal(s.calls.find(c=>c.command==='clear_media_thumbnail_cache').args.kind,'video');
 s.fail('clear_media_thumbnail_cache');s.button(tree,'사진 캐시 비우기').props.onClick();tree=await s.f.settle();
 assert.match(find(tree,n=>n.props?.role==='alert').props.children,/simulated cache error/);
 assert.ok(s.calls.every(c=>['media_cache_stats','clear_media_thumbnail_cache'].includes(c.command)));s.f.unmount();
});
test('cache usage refreshes when manual preparation finishes without re-reading during the batch',async()=>{
 const s=setup();s.f.render({active:true});let tree=await s.f.settle();
 const panel=tree=>find(tree,n=>n.type==='thumbnail-batch');
 panel(tree).props.onBusyChange(true);tree=await s.f.settle();
 assert.equal(s.calls.filter(call=>call.command==='media_cache_stats').length,1);
 panel(tree).props.onBusyChange(false);await s.f.settle();
 assert.equal(s.calls.filter(call=>call.command==='media_cache_stats').length,2);s.f.unmount();
});
