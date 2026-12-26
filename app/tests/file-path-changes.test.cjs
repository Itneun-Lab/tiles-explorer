const test=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('./helpers/hookFixture.cjs');
test('committed native moves are forwarded once and a late subscription is disposed after unmount',async()=>{
 let callback,resolve,stops=0;const changes=[];
 const f=fixture('../../src/components/useFilePathChanges.ts',{
  '@tauri-apps/api/event':{listen:async(name,handler)=>{assert.equal(name,'explorer:path-moved');callback=handler;return new Promise(done=>resolve=done);}},
  'file-explorer-lib':{publishRename:change=>changes.push(change)},
 });
 f.render();const change={oldPath:'D:\\source\\photo.jpg',newPath:'D:\\target\\photo (2).jpg'};
 callback({payload:change});assert.equal(changes[0],change);
 f.unmount();callback({payload:change});assert.equal(changes.length,1);
 resolve(()=>stops++);await f.settle();assert.equal(stops,1);
});
