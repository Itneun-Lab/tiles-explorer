const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find,loadPure}=require('./helpers/hookFixture.cjs');
const {popupStub}=require('./helpers/popupStub.cjs');

function setup(){
 const options=[];
 const f=fixture('../../src/components/CellPicker.tsx',{
  '../state/koreanParticle':loadPure('../../src/state/koreanParticle.ts'),
  '../state/panelLinks':loadPure('../../src/state/panelLinks.ts'),
  '../types':{SPLIT_GRID:{'1x2':{rows:1,cols:2}}},
  './usePopup':popupStub(options),
 });
 const calls=[];
 const props={layout:{split:'1x2',panes:[{id:'p0',type:'folder',path:'C:\\a',rowStart:0,colStart:0,rowSpan:1,colSpan:1},{id:'p1',type:'empty',path:'',rowStart:0,colStart:1,rowSpan:1,colSpan:1}]},
  sourcePaneId:'p0',cliLabel:'PowerShell',onPick:id=>calls.push(['pick',id]),onCancel:()=>calls.push(['cancel'])};
 return {f,props,calls,options};
}

test('cell picker uses the right particle and delegates Escape, focus-in and focus-return to the shared popup',()=>{
 const s=setup();
 const tree=s.f.render(s.props);
 const header=find(tree,n=>n.props?.className==='cell-picker-header');
 assert.ok([].concat(header.props.children).join('').includes('PowerShell을'));
 // Shared popup: Escape cancels (a confirm opened from here sits above it on the Escape stack),
 // focus starts on a selectable cell, and typed keys are kept inside the picker.
 const popup=s.options.at(-1);
 assert.equal(popup.focus,'.picker-cell:not(:disabled)');
 popup.onClose();assert.deepEqual(s.calls,[['cancel']]);
 const root=find(tree,n=>n.props?.className==='cell-picker');
 assert.equal(root.props.role,'dialog');assert.equal(typeof root.props.onKeyDown,'function');
 // The source cell is not selectable; the empty cell is.
 const cells=[];(function walk(n){if(!n||typeof n!=='object')return;if(Array.isArray(n))return n.forEach(walk);if(n.props?.className?.startsWith('picker-cell'))cells.push(n);[].concat(n.props?.children??[]).forEach(walk);})(tree);
 assert.deepEqual(cells.map(c=>c.props.disabled),[true,false]);
 cells[1].props.onClick();assert.deepEqual(s.calls.at(-1),['pick','p1']);
 s.f.unmount();
});

test('cell picker says a viewer with no file is free, and that one with a file gets replaced',()=>{
 const s=setup();
 const cell={rowStart:0,colStart:1,rowSpan:1,colSpan:1};
 const text=pane=>{
  const tree=s.f.render({...s.props,layout:{split:'1x2',panes:[s.props.layout.panes[0],{...cell,...pane}]}});
  const descriptions=[];(function walk(n){if(!n||typeof n!=='object')return;if(Array.isArray(n))return n.forEach(walk);if(n.props?.className==='picker-desc')descriptions.push([].concat(n.props.children).join(''));[].concat(n.props?.children??[]).forEach(walk);})(tree);
  return descriptions[1];
 };
 assert.equal(text({id:'p1',type:'empty',path:''}),'빈 셀 · 이 자리에 새 PowerShell');
 assert.equal(text({id:'p1',type:'view',path:''}),'빈 뷰어 · 이 자리에 새 PowerShell');
 assert.equal(text({id:'p1',type:'view',path:'C:\\a\\photo.jpg'}),'기존 뷰어 패널 교체 → 새 PowerShell');
 assert.equal(text({id:'p1',type:'folder',path:''}),'폴더 패널 교체 (내 PC → PowerShell)');
 s.f.unmount();
});
