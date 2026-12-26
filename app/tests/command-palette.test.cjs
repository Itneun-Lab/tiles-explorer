const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find}=require('./helpers/hookFixture.cjs');
const {popupStub}=require('./helpers/popupStub.cjs');
function setup(){
 const calls=[],frames=[],popups=[];
 const previous={isConnected:true,focus:()=>calls.push('restore')};
 const input={focus:options=>calls.push(['focus',options.preventScroll])};
 const list={scrollTop:0,clientHeight:70};
 const dialog={showModal:()=>calls.push('show'),close:()=>calls.push('close'),querySelector(selector){if(selector==='input')return input;const index=Number(selector.slice('#command-'.length));return{offsetTop:index*40,offsetHeight:40,scrollIntoView(){throw Error('Ancestor scroll must never run');}};}};
 const commands=['새 폴더','폴더 열기','설정 열기','다음 파일'].map((label,index)=>({id:String(index),label,run:()=>calls.push('run:'+index)}));
 const f=fixture('../../src/components/CommandPalette.tsx',{'react-dom':{createPortal:node=>node},'./usePopup':popupStub(popups)},{document:{activeElement:previous,body:{}},requestAnimationFrame:fn=>frames.push(fn)});
 const props={commands,theme:'ink',onClose:()=>calls.push('dismiss')};
 const tree=f.render(props,node=>{node.props.ref.current=dialog;find(node,n=>n.props?.id==='command-results').props.ref.current=list;});
 return{f,tree,calls,frames,list,popups};
}
test('palette focuses before paint without ancestor scrolling; Escape and focus return go through the shared popup',()=>{
 const s=setup();assert.deepEqual(s.calls,['show',['focus',true]]);assert.equal(s.list.scrollTop,0);
 // Escape/focus restore are owned by usePopup (its ref is the dialog, closing is onClose).
 assert.equal(s.popups.length>0,true);assert.equal(s.popups.at(-1).ref.current,s.tree.props.ref.current);
 s.popups.at(-1).onClose();assert.equal(s.calls.at(-1),'dismiss');
 s.f.unmount();assert.equal(s.calls.at(-1),'close');
});
test('palette keyboard scroll stays inside results; hover and filtering do not scroll the workspace',async()=>{
 const s=setup();const key=key=>({key,nativeEvent:{},preventDefault(){}});
 s.tree.props.onKeyDown(key('ArrowUp'));let tree=await s.f.settle();assert.equal(s.list.scrollTop,90);
 assert.equal(find(tree,n=>n.props?.role==='combobox').props['aria-activedescendant'],'command-3');
 find(tree,n=>n.props?.id==='command-0').props.onMouseEnter();tree=await s.f.settle();assert.equal(s.list.scrollTop,90);
 find(tree,n=>n.props?.role==='combobox').props.onChange({target:{value:'폴더'}});tree=await s.f.settle();assert.equal(s.list.scrollTop,0);
 tree.props.onKeyDown(key('Enter'));s.f.unmount();s.frames.forEach(fn=>fn());assert.equal(s.calls.at(-1),'run:0');
});
