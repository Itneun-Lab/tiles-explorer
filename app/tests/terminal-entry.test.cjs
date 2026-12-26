const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find,loadPure}=require('./helpers/hookFixture.cjs');
const {popupStub}=require('./helpers/popupStub.cjs');
const cli=loadPure('../../../library/cmd-lib/src/lib/resolveShell.ts');
test('direct terminal creation offers only CMD and PowerShell and never probes AI installation',async()=>{
 const calls=[];const body={};
 const f=fixture('../../src/components/EmptyChooser.tsx',{
  'cmd-lib/cli':cli,'./AppIcon':{default:'icon'},'./usePopup':popupStub(),'../state/uiprefs':{fixedCoord:value=>value},
 },{document:{body,activeElement:body,addEventListener(){},removeEventListener(){}},requestAnimationFrame:()=>1,cancelAnimationFrame(){}});
 let tree=f.render({onPick:(...args)=>calls.push(args)});
 find(tree,n=>n.props?.['aria-haspopup']==='menu').props.onClick();tree=await f.settle();
 const menu=find(tree,n=>n.props?.role==='menu');
 const items=menu.props.children;assert.equal(items.length,2);
 assert.deepEqual(Array.from(items,item=>find(item,n=>n.props?.className==='empty-cli-label').props.children),['Cmd','PowerShell']);
 items[0].props.onClick();await f.settle();assert.deepEqual(calls,[['cmd','cmd']]);
 tree=f.render();find(tree,n=>n.props?.['aria-haspopup']==='menu').props.onClick();tree=await f.settle();
 find(tree,n=>n.props?.role==='menu').props.children[1].props.onClick();await f.settle();
 assert.deepEqual(calls,[['cmd','cmd'],['cmd','powershell']]);f.unmount();
});
