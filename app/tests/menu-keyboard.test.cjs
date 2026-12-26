const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find}=require('./helpers/hookFixture.cjs');
const {loadPure}=require('./helpers/hookFixture.cjs');
const {popupStub}=require('./helpers/popupStub.cjs');
const cli=loadPure('../../../library/cmd-lib/src/lib/resolveShell.ts');

const key=(name,extra={})=>{const e={key:name,nativeEvent:{isComposing:false},prevented:false,stopped:false,
 preventDefault(){e.prevented=true;},stopPropagation(){e.stopped=true;},...extra};return e;};
const tabIndexes=menu=>Array.from(menu.props.children,item=>item.props.tabIndex);
const documentStub=()=>{const body={};return {body,activeElement:body,addEventListener(){},removeEventListener(){}};};

async function exercise(f,tree,trigger){
 // ArrowDown on the closed trigger opens the menu on the first item.
 let e=key('ArrowDown');trigger(tree).props.onKeyDown(e);tree=await f.settle();
 assert.ok(e.prevented&&e.stopped);
 let menu=find(tree,n=>n.props?.role==='menu');assert.ok(menu);
 assert.deepEqual(tabIndexes(menu),[0,-1]);
 assert.ok(Array.from(menu.props.children).every(item=>item.props.role==='menuitem'));
 // Down/Up wrap, Home/End jump.
 const step=async(name,expected)=>{const ev=key(name);find(tree,n=>n.props?.role==='menu').props.onKeyDown(ev);tree=await f.settle();
  assert.ok(ev.prevented&&ev.stopped,name);assert.deepEqual(tabIndexes(find(tree,n=>n.props?.role==='menu')),expected,name);};
 await step('ArrowDown',[-1,0]);await step('ArrowDown',[0,-1]);await step('ArrowUp',[-1,0]);
 await step('Home',[0,-1]);await step('End',[-1,0]);
 // Unhandled keys and IME composition pass through untouched.
 const other=key('a');find(tree,n=>n.props?.role==='menu').props.onKeyDown(other);assert.ok(!other.prevented&&!other.stopped);
 const ime=key('ArrowDown',{nativeEvent:{isComposing:true}});find(tree,n=>n.props?.role==='menu').props.onKeyDown(ime);tree=await f.settle();
 assert.ok(!ime.prevented);assert.deepEqual(tabIndexes(find(tree,n=>n.props?.role==='menu')),[-1,0]);
 // Tab closes without hijacking focus movement.
 const tab=key('Tab');find(tree,n=>n.props?.role==='menu').props.onKeyDown(tab);tree=await f.settle();
 assert.ok(!tab.prevented);assert.equal(find(tree,n=>n.props?.role==='menu'),null);
 // ArrowUp on the closed trigger opens on the last item.
 trigger(tree).props.onKeyDown(key('ArrowUp'));tree=await f.settle();
 assert.deepEqual(tabIndexes(find(tree,n=>n.props?.role==='menu')),[-1,0]);
 return tree;
}

test('EmptyChooser terminal menu supports WAI-ARIA arrow-key navigation',async()=>{
 const calls=[];
 const f=fixture('../../src/components/EmptyChooser.tsx',{
  'cmd-lib/cli':cli,'./AppIcon':{default:'icon'},'./usePopup':popupStub(),'../state/uiprefs':{fixedCoord:value=>value},
 },{document:documentStub(),window:{innerWidth:1000,innerHeight:800},requestAnimationFrame:()=>1,cancelAnimationFrame(){}});
 let tree=f.render({onPick:(...args)=>calls.push(args)});
 tree=await exercise(f,tree,t=>find(t,n=>n.props?.['aria-haspopup']==='menu'));
 // Activation is unchanged: choosing the focused item picks it.
 find(tree,n=>n.props?.role==='menu').props.children[1].props.onClick();await f.settle();
 assert.deepEqual(calls,[['cmd','powershell']]);f.unmount();
});

test('cmd-lib AddTabMenu supports WAI-ARIA arrow-key navigation',async()=>{
 const f=fixture('../../../library/cmd-lib/src/components/TerminalTabs.tsx',{
  './Terminal':{default:'terminal'},'../lib/resolveShell':cli,'../lib/escRelease':{onEscRelease(){}},
 },{document:documentStub()});
 const host=f.render({theme:'dark',initialCli:'cmd',resolveCli:()=>({})});
 const addMenu=find(host,n=>typeof n.type==='function'&&n.type.name==='AddTabMenu');
 const picks=[];f.useComponent(addMenu.type);
 let tree=f.render({onPick:k=>picks.push(k)});
 tree=await exercise(f,tree,t=>find(t,n=>n.props?.['aria-haspopup']==='menu'));
 find(tree,n=>n.props?.role==='menu').props.children[0].props.onClick();await f.settle();
 assert.deepEqual(picks,['cmd']);f.unmount();
});
