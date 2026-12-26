const test=require('node:test');
const assert=require('node:assert/strict');
const {loadPure}=require('./helpers/hookFixture.cjs');
const {paneNumber,panesInOrder,focusPane,rememberPaneFocus}=loadPure('../../src/components/paneFocus.ts');

const key=(code,mods={})=>({code,altKey:true,ctrlKey:false,shiftKey:false,metaKey:false,...mods});
test('only Alt with a top-row digit 1-9 picks a pane, whatever the keyboard layout',()=>{
 assert.equal(paneNumber(key('Digit1')),1);
 assert.equal(paneNumber(key('Digit4')),4);
 assert.equal(paneNumber(key('Digit9')),9);
 assert.equal(paneNumber(key('Digit0')),0);
 assert.equal(paneNumber(key('Numpad1')),0);
 assert.equal(paneNumber(key('KeyA')),0);
 assert.equal(paneNumber(key('Digit1',{altKey:false})),0);
 for(const mod of ['ctrlKey','shiftKey','metaKey'])assert.equal(paneNumber(key('Digit1',{[mod]:true})),0,mod); // Alt+Shift+arrows, AltGr (Ctrl+Alt) stay free
});

// A minimal DOM: a tab holding panes that hold focusable controls.
function dom(){
 const state={active:null};
 const node=(cls,box,parent)=>{const n={cls,box,parent,children:[],isConnected:true,hidden:false,disabled:false,
  getClientRects(){for(let p=n;p;p=p.parent)if(p.hidden||!p.isConnected)return [];return [{}];},
  getBoundingClientRect(){return n.box;},
  matches(sel){return sel===':disabled'&&n.disabled;},
  closest(sel){for(let p=n;p;p=p.parent)if(sel==='.'+p.cls)return p;return null;},
  contains(other){for(let p=other;p;p=p.parent)if(p===n)return true;return false;},
  querySelectorAll(sel){const all=sel.split(',').map(s=>s.trim());return n.children.flatMap(c=>[...(all.some(s=>s==='.'+c.cls)?[c]:[]),...c.querySelectorAll(sel)]);},
  focus(options){state.active=n;state.options=options;},
 };if(parent)parent.children.push(n);return n;};
 const tab=node('tab-content',{top:0,left:0});
 const pane=(top,left)=>{const p=node('pane-cell',{top,left},tab);return {p,list:node('fe-file-list',{},p),input:node('fe-address',{},p)};};
 return {state,tab,node,pane};
}
test('panes are numbered left to right, then down, not in layout order',()=>{
 const d=dom();
 const br=d.pane(300,400),tl=d.pane(0,0),bl=d.pane(300.5,0),tr=d.pane(1,400); // sub-pixel row offsets still count as one row
 assert.deepEqual(Array.from(panesInOrder(d.tab)),[tl.p,tr.p,bl.p,br.p]);
 tr.p.hidden=true;
 assert.deepEqual(Array.from(panesInOrder(d.tab)),[tl.p,bl.p,br.p],'a hidden pane is skipped');
});
test('a merged pane counts at its top-left cell',()=>{
 const d=dom();
 const right2=d.pane(300,400),left=d.pane(0,0),right1=d.pane(0,400); // left spans both rows
 assert.deepEqual(Array.from(panesInOrder(d.tab)),[left.p,right1.p,right2.p]);
});
test('focusing a pane goes to its working area, then to where it was left',()=>{
 const d=dom();const a=d.pane(0,0),b=d.pane(0,400);
 assert.equal(focusPane(d.tab,2,null),true);
 assert.equal(d.state.active,b.list);
 assert.equal(d.state.options.preventScroll,true);
 rememberPaneFocus(b.input);
 assert.equal(focusPane(d.tab,1,b.input),true);
 assert.equal(d.state.active,a.list);
 assert.equal(focusPane(d.tab,2,a.list),true);
 assert.equal(d.state.active,b.input,'the remembered address bar');
 b.input.disabled=true;
 focusPane(d.tab,2,a.list);
 assert.equal(d.state.active,b.list,'a disabled remembered control falls back to the working area');
});
test('a pane that already has the focus keeps it, and a missing number does nothing',()=>{
 const d=dom();const a=d.pane(0,0);d.pane(0,400);
 rememberPaneFocus(a.input);
 assert.equal(focusPane(d.tab,1,a.list),true);
 assert.equal(d.state.active,null,'the caret stays where it is inside the pane');
 assert.equal(focusPane(d.tab,3,a.list),false);
 assert.equal(d.state.active,null);
});
test('App handles Alt+number before panes see it',()=>{
 const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/App.tsx'),'utf8');
 assert.match(source,/const number = paneNumber\(e\);[\s\S]{0,400}focusPane\(tab, number, document\.activeElement\)[\s\S]{0,120}e\.stopPropagation\(\);[\s\S]{0,80}addEventListener\("keydown", onKey, true\)/);
 assert.match(source,/rememberTabFocus\(target\); rememberPaneFocus\(target\);/);
});
