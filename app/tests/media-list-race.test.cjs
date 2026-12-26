const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find,loadPure}=require('./helpers/hookFixture.cjs');
for(const [kind,viewer,grid,property] of [['photo','Photo','PhotoGrid','images'],['video','Video','VideoGrid','videos']]){
 function setup(){
  const requests=[];
  const f=fixture(`../../../library/${kind}-lib/src/components/${viewer}Viewer.tsx`,{
   '../../../file-domain/path':loadPure('../../../library/file-domain/path.ts'),
   '../../../file-domain/formats':loadPure('../../../library/file-domain/formats.ts'),
   '@tauri-apps/api/core':{invoke:(command,args)=>new Promise((resolve,reject)=>requests.push({command,args,resolve,reject}))},
   '@tauri-apps/plugin-dialog':{open:async()=>null},'./TitleBar':{default:'title'},
   [`./${grid}`]:{default:'grid'},'./PhotoDisplay':{default:'display'},'./VideoPlayer':{default:'player'},
   '../lib/decodeHeic':{acquireHeicCache(){},releaseHeicCache(){}},
  },{console:{error(){}}});
  const entry=path=>({path,name:path.split('\\').pop(),modifiedMs:0,size:10});
  return {f,requests,entry,read:tree=>find(tree,n=>n.type==='grid')?.props[property]};
 }
 test(`${viewer} directory responses arriving out of order cannot replace the latest directory`,async()=>{
  const s=setup();s.f.render({initialPath:'D:\\Old',showTitleBar:false});await s.f.settle();
  s.f.render({initialPath:'D:\\New',showTitleBar:false});await s.f.settle();
  s.requests[1].resolve([s.entry('D:\\New\\new.jpg')]);let tree=await s.f.settle();assert.equal(s.read(tree)[0].path,'D:\\New\\new.jpg');
  s.requests[0].resolve([s.entry('D:\\Old\\old.jpg')]);tree=await s.f.settle();assert.equal(s.read(tree)[0].path,'D:\\New\\new.jpg');s.f.unmount();
 });
 test(`${viewer} stale errors cannot cover a successfully opened newer directory`,async()=>{
  const s=setup();s.f.render({initialPath:'D:\\Old',showTitleBar:false});await s.f.settle();
  s.f.render({initialPath:'D:\\New',showTitleBar:false});await s.f.settle();
  s.requests[1].resolve([s.entry('D:\\New\\new.jpg')]);await s.f.settle();s.requests[0].reject(Error('stale failure'));
  const tree=await s.f.settle();assert.equal(find(tree,n=>n.props?.role==='alert'),null);s.f.unmount();
 });
 test(`${viewer} an older folder response cannot replace a newer file-open request`,async()=>{
  const s=setup();s.f.render({initialPath:'D:\\Old',showTitleBar:false});await s.f.settle();
  s.f.render({initialPath:'D:\\Old',initialFile:'D:\\New\\selected.jpg',showTitleBar:false});await s.f.settle();
  s.requests[1].resolve([s.entry('D:\\New\\selected.jpg')]);await s.f.settle();
  s.requests[0].resolve([s.entry('D:\\Old\\old.jpg')]);const tree=await s.f.settle();
  const current=find(tree,n=>n.type==='display'||n.type==='player');assert.ok(current);
  assert.equal(current.props[property][0].path,'D:\\New\\selected.jpg');s.f.unmount();
 });
 test(`${viewer} cancelling the initial file does not keep an empty viewer loading forever`,async()=>{
  const s=setup();s.f.render({initialFile:'D:\\Old\\pending.jpg',showTitleBar:false});await s.f.settle();
  s.f.render({showTitleBar:false});let tree=await s.f.settle();assert.equal(find(tree,n=>n.type==='grid'),null);
  s.requests[0].resolve([s.entry('D:\\Old\\pending.jpg')]);tree=await s.f.settle();assert.equal(find(tree,n=>n.type==='display'||n.type==='player'),null);s.f.unmount();
 });
 if(kind==='photo')test('Photo file selection follows the latest sort choice while its folder list is still loading',async()=>{
  const s=setup();let tree=s.f.render({initialFile:'D:\\New\\2.jpg',showTitleBar:false});await s.f.settle();
  find(tree,n=>n.type==='button'&&n.props.title==='수정일 정렬').props.onClick();await s.f.settle();
  s.requests[0].resolve([{...s.entry('D:\\New\\1.jpg'),modifiedMs:20},{...s.entry('D:\\New\\2.jpg'),modifiedMs:10}]);tree=await s.f.settle();
  const display=find(tree,n=>n.type==='display');assert.equal(display.props.images[display.props.index].path,'D:\\New\\2.jpg');s.f.unmount();
 });
}
