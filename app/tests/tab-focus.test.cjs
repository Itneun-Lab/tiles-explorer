const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture,loadPure}=require('./helpers/hookFixture.cjs');

function setup(){
 let frameId=0,modal=false;const listeners={};const window={addEventListener:(type,fn)=>{listeners[type]=fn;}};
 const frames=new Map(),calls=[];
 const node=(name,parent=null,selector='')=>({name,parent,selector,isConnected:true,hidden:false,disabled:false,children:[],
  contains(other){for(let p=other;p;p=p.parent)if(p===this)return true;return false;},
  getClientRects(){for(let p=this;p;p=p.parent)if(p.hidden)return [];return this.isConnected?[{}]:[];},
  matches(sel){return sel===':disabled'&&this.disabled;},
  closest(sel){for(let p=this;p;p=p.parent)if(p.selector===sel)return p;return null;},
  querySelectorAll(sel){return this.children.flatMap(c=>[...(c.selector===sel||sel.startsWith('[tabindex]')&&c.focusable?[c]:[]),...c.querySelectorAll(sel)]);},
  focus(options){calls.push({name,options});document.activeElement=this;},
 });
 const document={body:node('body'),activeElement:null,querySelector:()=>modal?{}:null};document.activeElement=document.body;
 const host=node('host');
 const append=(name,parent,selector)=>{const n=node(name,parent,selector);parent.children.push(n);return n;};
 const a=append('a',host,'.tab-content'),b=append('b',host,'.tab-content');
 const ap=append('ap',a,'.pane-cell'),bp=append('bp',b,'.pane-cell');
 const al=append('a list',ap,'.fe-file-list'),bl=append('b list',bp,'.fe-file-list');
 const vp=append('viewer pane',b,'.pane-cell'),viewer=append('viewer',vp,'.view-body');
 const input=append('page input',vp,'input');input.focusable=true;
 let activeTab=a;
 host.querySelector=()=>activeTab;
 const hostRef={current:host};
 const f=fixture('../../src/components/useTabFocus.ts',{'./paneFocus':loadPure('../../src/components/paneFocus.ts')}, {document,window,
  requestAnimationFrame:fn=>{frames.set(++frameId,fn);return frameId;},cancelAnimationFrame:id=>frames.delete(id),
 });
 f.useComponent(({id})=>f.defaultComponent(hostRef,id));
 const render=id=>{activeTab=id==='a'?a:b;a.hidden=activeTab!==a;b.hidden=activeTab!==b;return f.render({id});};
 const flush=()=>{const pending=[...frames.values()];frames.clear();pending.forEach(fn=>fn());};
 return {f,render,flush,calls,document,listeners,a,b,al,bl,viewer,input,vp,append,node,setModal:value=>{modal=value;}};
}
test('returning to a tab restores its own last viewer control instead of the first explorer',()=>{
 const s=setup();s.render('a');s.flush();
 let remember=s.render('b');s.flush();remember(s.input);
 s.render('a');s.document.activeElement=s.document.body;s.flush();
 s.render('b');s.document.activeElement=s.document.body;s.flush();
 assert.equal(s.calls.at(-1).name,'page input');
 assert.equal(s.calls.at(-1).options.preventScroll,true);s.f.unmount();
});
test('a removed or disabled remembered control falls back to its own pane content',()=>{
 for(const disabled of [false,true]){
  const s=setup();s.render('a');s.flush();const remember=s.render('b');s.flush();remember(s.input);
  s.render('a');s.flush();
  s.input.isConnected=disabled;s.input.disabled=disabled;
  s.render('b');s.document.activeElement=s.document.body;s.flush();
  assert.equal(s.calls.at(-1).name,'viewer');s.f.unmount();
 }
});
test('tab restoration preserves visible settings, tab-bar focus, and an open modal',()=>{
 const s=setup();s.render('a');s.flush();
 const settings=s.node('settings input');s.document.activeElement=settings;
 s.render('b');s.flush();assert.equal(s.document.activeElement,settings);
 s.document.activeElement=s.document.body;s.setModal(true);
 const count=s.calls.length;s.render('a');s.flush();assert.equal(s.calls.length,count);s.f.unmount();
});
test('rapid tab switches cancel previous restoration frames and hidden tabs cannot steal focus',()=>{
 const s=setup();s.render('a');s.render('b');s.render('a');s.flush();
 assert.deepEqual(s.calls.map(c=>c.name),['a list']);
 s.render('b');s.document.activeElement=s.al;s.flush();
 assert.equal(s.calls.at(-1).name,'b list');s.f.unmount();
});

test('focus before any key or click draws no keyboard outline; after input the browser decides',()=>{
 const s=setup();s.render('a');s.flush();
 assert.equal(s.calls[0].name,'a list');assert.equal(s.calls[0].options.focusVisible,false);
 s.listeners.pointerdown();s.render('b');s.document.activeElement=s.document.body;s.flush();
 assert.equal(s.calls.at(-1).name,'b list');assert.equal('focusVisible' in s.calls.at(-1).options,false);s.f.unmount();
});
