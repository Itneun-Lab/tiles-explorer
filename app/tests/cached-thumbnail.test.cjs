const test=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('./helpers/hookFixture.cjs');
test('photo previews request the disk cache first, version source changes, and retain HEIC fallback',async()=>{
 const f=fixture('../../../library/photo-lib/src/components/CachedThumbnail.tsx',{
  '../../../file-domain/thumbnailRefresh':{thumbnailRevision:()=>0,subscribeThumbnails:()=>()=>{}},
  '@tauri-apps/api/core':{convertFileSrc:path=>'thumb:'+path},
  './HeicImage':{default:'heic-fallback'},
  '../lib/decodeHeic':{isHeicPath:path=>path.endsWith('.heic')},
 });
 let image={path:'photo.heic',name:'photo',modifiedMs:1,size:10};
 let tree=f.render({image});assert.equal(tree.type,'img');assert.match(tree.props.src,/w=512&v=1-10/);
 tree.props.onError();tree=await f.settle();assert.equal(tree.type,'heic-fallback');
 image={...image,modifiedMs:2};f.render({image});tree=await f.settle();assert.equal(tree.type,'img');assert.match(tree.props.src,/v=2-10/);
 f.unmount();
});
