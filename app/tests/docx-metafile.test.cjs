const test=require('node:test'),assert=require('node:assert/strict');
const {loadPure}=require('./helpers/hookFixture.cjs');
const metafile=loadPure('../../../library/docx-lib/src/metafile.ts');

test('EMF and WMF pictures are recognised by signature; other pictures are not',()=>{
  const emf=new Uint8Array(88);emf[0]=1;emf.set([0x20,0x45,0x4d,0x46],40);
  assert.equal(metafile.isMetafile(emf),true);
  const placeable=new Uint8Array(40);placeable.set([0xd7,0xcd,0xc6,0x9a]);
  assert.equal(metafile.isMetafile(placeable),true);
  const wmf=new Uint8Array(18);wmf.set([1,0,9,0,0,3]);
  assert.equal(metafile.isMetafile(wmf),true);
  const png=new Uint8Array(64);png.set([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
  assert.equal(metafile.isMetafile(png),false);
  const jpeg=new Uint8Array(64);jpeg.set([0xff,0xd8,0xff,0xe0]);
  assert.equal(metafile.isMetafile(jpeg),false);
  // A file too short to hold the EMF signature, or with the first field only.
  assert.equal(metafile.isMetafile(new Uint8Array([1,0,0,0])),false);
  assert.equal(metafile.isMetafile(new Uint8Array(0)),false);
});

test('the bitmap asked for is twice the shown width, within sensible limits',()=>{
  assert.equal(metafile.bitmapWidth(200),400);
  assert.equal(metafile.bitmapWidth(511.2),1022);
  assert.equal(metafile.bitmapWidth(10),64);
  assert.equal(metafile.bitmapWidth(5000),4096);
  // A picture with no size on screen yet: let the app use the picture's own size.
  assert.equal(metafile.bitmapWidth(0),0);
});
