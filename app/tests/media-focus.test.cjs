const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture,find,loadPure}=require('./helpers/hookFixture.cjs');

for(const kind of ['image','video'])test(`late ${kind} loading respects the active pane and persistent control focus`,async()=>{
 const body={},ownCanvas={closest:()=>null},otherPane={closest:()=>null},toolbar={closest:()=>({})};
 const document={body,activeElement:otherPane};
 const entry={path:kind==='image'?'Q:\\QA\\1.png':'Q:\\QA\\1.mp4',name:'1',modifiedMs:0};
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 const imports={
  '../../../../library/file-domain/thumbnailRefresh':{thumbnailRevision:()=>0,subscribeThumbnails:()=>()=>{}},
  '../../../../library/document-view/popover':{openViewerPopover(){}},
  '../../../../library/document-view/keyboard':{focusDocumentViewer(){}},
  '../../../../library/file-domain/formats':loadPure('../../../library/file-domain/formats.ts'),
  '../../../../library/file-domain/path':loadPure('../../../library/file-domain/path.ts'),
  '../../../../library/photo-lib/src/lib/decodeHeic':{acquireHeicCache(){},releaseHeicCache(){}},
  '../../../../library/photo-lib/src/components/PhotoGrid':{default:'grid'},
  '../../../../library/photo-lib/src/components/CachedThumbnail':{default:'thumbnail'},
  '../../../../library/photo-lib/src/components/PhotoDisplay':{default:'photo'},
  '../../../../library/video-lib/src/components/VideoPlayer':{default:'video'},
  '@tauri-apps/api/core':{convertFileSrc:p=>p,invoke:async command=>{await gate;return (command==='list_images')===(kind==='image')?[entry]:[];}},
  '@tauri-apps/plugin-dialog':{open:async()=>null},
  '@tanstack/react-virtual':{},'photo-lib/styles.css':{},'video-lib/styles.css':{},'./mediaViewer.css':{},
 };
 const f=fixture('../../src/panes/viewers/MediaViewer.tsx',imports,{document});
 const props={initialFile:entry.path,theme:'light',active:true,onCurrentFileChange(){}};
 const root={getClientRects:()=>[{}],contains:el=>el===ownCanvas||el===toolbar};
 f.render(props,tree=>{tree.props.ref.current=root;});
 release();let tree=await f.settle();
 const child=tree=>find(tree,n=>n.type===(kind==='image'?'photo':'video'));
 assert.equal(child(tree).props.autoFocus,false,'other pane keeps focus when native listing completes');
 document.activeElement=toolbar;tree=f.render(props);assert.equal(child(tree).props.autoFocus,false);
 document.activeElement=body;tree=f.render({...props,active:false});assert.equal(child(tree).props.autoFocus,false);
 tree=f.render({...props,linkedPreview:true});assert.equal(child(tree).props.autoFocus,false);
 tree=f.render(props);assert.equal(child(tree).props.autoFocus,true,'new active viewer can take otherwise empty focus');
 document.activeElement=ownCanvas;tree=f.render(props);assert.equal(child(tree).props.autoFocus,true,'navigation within the viewer can retain its working area');
 root.getClientRects=()=>[];tree=f.render(props);assert.equal(child(tree).props.autoFocus,false,'hidden viewer never focuses');
 f.unmount();
});
