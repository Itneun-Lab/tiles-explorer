const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const test=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('./helpers/hookFixture.cjs');

function loadCore(globals){
 const exports={};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../src/components/popupCore.ts'),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{exports,...globals});
 return exports;
}

/** Minimal DOM: elements know their parent, focus moves document.activeElement. */
function dom(){
 const frames=[],windowListeners=new Map(),documentListeners=new Map();
 const document={body:null,activeElement:null,dialogs:[],panes:[],
  addEventListener:(t,fn)=>documentListeners.set(t,fn),removeEventListener:t=>documentListeners.delete(t),
  querySelectorAll:selector=>selector==='dialog[open]'?document.dialogs:[],
  querySelector:selector=>selector==='dialog[open]'?document.dialogs[0]??null:document.pane??null};
 const window={addEventListener:(t,fn)=>windowListeners.set(t,fn),removeEventListener:t=>windowListeners.delete(t)};
 const el=(name,parent=null)=>{
  const node={name,parent,isConnected:true,children:[],focusable:false,
   contains(other){for(let p=other;p;p=p.parent)if(p===this)return true;return false;},
   getClientRects(){return this.isConnected?[{}]:[];},
   closest(selector){for(let p=this;p;p=p.parent)if(p.selector===selector)return p;return null;},
   querySelectorAll(selector){return this.children.flatMap(c=>[...(c.focusable&&selector.includes('button')||c.matchSelector===selector?[c]:[]),...c.querySelectorAll(selector)]);},
   querySelector(selector){return this.querySelectorAll(selector)[0]??(this.selectorMap?.[selector]??null);},
   focus(){document.activeElement=this;node.focused=(node.focused||0)+1;}};
  parent?.children.push(node);return node;
 };
 document.body=el('body');document.activeElement=document.body;
 const flush=()=>{const run=frames.splice(0);run.forEach(fn=>fn());};
 return {document,window,el,flush,requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},windowListeners};
}
const escape=(extra={})=>{const e={key:'Escape',isComposing:false,prevented:false,stopped:false,
 preventDefault(){e.prevented=true;},stopImmediatePropagation(){e.stopped=true;},...extra};return e;};

test('Escape reaches only the topmost popup and never the UI underneath',()=>{
 const d=dom(),core=loadCore(d);const closed=[];
 const lower=core.pushPopup({el:()=>null,close:()=>closed.push('lower')});
 const upper=core.pushPopup({el:()=>null,close:()=>closed.push('upper')});
 const handler=d.windowListeners.get('keydown');assert.ok(handler);
 let e=escape();handler(e);assert.deepEqual(closed,['upper']);assert.ok(e.prevented&&e.stopped);
 upper();e=escape();handler(e);assert.deepEqual(closed,['upper','lower']);
 // Other keys and IME composition are untouched.
 for(const extra of [{key:'Enter'},{isComposing:true}]){e=escape(extra);handler(e);assert.ok(!e.prevented&&!e.stopped);}
 assert.equal(closed.length,2);
 lower();assert.equal(d.windowListeners.get('keydown'),undefined,'listener is removed with the last popup');
 // With nothing open Escape is not swallowed.
 e=escape();handler(e);assert.ok(!e.prevented&&!e.stopped);
});

test('an unrelated open native dialog keeps Escape; a dialog containing the popup does not',()=>{
 const d=dom(),core=loadCore(d);let closed=0;
 const dialog=d.el('dialog'),inner=d.el('inner',dialog),outside=d.el('outside');
 d.document.dialogs=[dialog];
 let entryEl=outside;
 const remove=core.pushPopup({el:()=>entryEl,close:()=>closed++});
 const handler=d.windowListeners.get('keydown');
 let e=escape();handler(e);assert.equal(closed,0);assert.ok(!e.prevented);
 entryEl=inner;e=escape();handler(e);assert.equal(closed,1);assert.ok(e.prevented);
 remove();
});

test('tab wrap, viewport clamp and focus restore helpers',()=>{
 const d=dom(),core=loadCore(d);
 const [a,b,c]=['a','b','c'].map(n=>d.el(n));
 const items=[a,b,c];
 assert.equal(core.tabWrapTarget(items,c,false),a);assert.equal(core.tabWrapTarget(items,a,true),c);
 assert.equal(core.tabWrapTarget(items,b,false),null);assert.equal(core.tabWrapTarget(items,b,true),null);
 assert.equal(core.tabWrapTarget(items,d.document.body,false),a);assert.equal(core.tabWrapTarget(items,d.document.body,true),c);
 assert.equal(core.tabWrapTarget([],null,false),null);
 assert.equal(core.clampAxis(950,200,1000),792);assert.equal(core.clampAxis(-30,200,1000),8);assert.equal(core.clampAxis(100,2000,1000),8);
 // restoreFocusNow
 // The pane lists a tree favorite before the file list in DOM order; the file list is the better target.
 const prev=d.el('prev'),pane=d.el('pane-target'),favorite=d.el('tree favorite');
 d.document.pane={querySelectorAll:selector=>selector==='.fe-file-list'?[pane]:selector.startsWith('[tabindex]')?[favorite,pane]:[]};
 core.restoreFocusNow(prev);assert.equal(d.document.activeElement,prev);
 d.document.activeElement=d.document.body;prev.isConnected=false;core.restoreFocusNow(prev);
 assert.equal(d.document.activeElement,pane,'falls back to the active pane when the old control is gone');
 const other=d.el('other');d.document.activeElement=other;core.restoreFocusNow(prev);
 assert.equal(d.document.activeElement,other,'focus a user moved elsewhere is kept');
 d.document.activeElement=d.document.body;d.document.dialogs=[d.el('d')];core.restoreFocusNow(pane);
 assert.equal(d.document.activeElement,d.document.body,'never steals focus from another open dialog');
});

function hookSetup(options){
 const d=dom(),core=loadCore(d);
 const opener=d.el('opener'),root=d.el('popup'),first=d.el('first',root),last=d.el('last',root);
 first.focusable=last.focusable=true;
 d.document.activeElement=opener;
 const mousedown=[];
 d.document.addEventListener=(type,fn)=>d.document.listeners=Object.assign(d.document.listeners??{},{[type]:fn});
 d.document.removeEventListener=type=>{if(d.document.listeners)delete d.document.listeners[type];};
 const f=fixture('../../src/components/usePopup.ts',{'./popupCore':core},d);
 const closed=[];
 const props={onClose:()=>closed.push('close'),ref:{current:root},...options};
 f.useComponent(p=>f.exports.usePopup(p));
 return {d,f,opener,root,first,last,closed,props,mousedown};
}

test('usePopup: focus moves in on open, Escape closes, focus returns to the opener on close',()=>{
 const s=hookSetup({focus:true});
 s.f.render(s.props);
 assert.equal(s.d.document.activeElement,s.first);
 const handler=s.d.windowListeners.get('keydown');
 const e=escape();handler(e);assert.deepEqual(s.closed,['close']);assert.ok(e.stopped);
 s.root.isConnected=false;s.d.document.activeElement=s.d.document.body; // popup removed, focus fell to <body>
 s.f.unmount();s.d.flush();
 assert.equal(s.d.document.activeElement,s.opener);
 assert.equal(s.d.windowListeners.get('keydown'),undefined);
});

test('usePopup: an effect re-run while the popup stays mounted does not steal focus back',()=>{
 const s=hookSetup({focus:true});
 s.f.render(s.props);s.first.focus();
 s.f.unmount();s.d.flush(); // root still connected: not a close
 assert.equal(s.d.document.activeElement,s.first);
});

test('usePopup: focus the user moved elsewhere is not overridden on close, and a lost opener falls back to the pane',()=>{
 let s=hookSetup({});
 s.f.render(s.props);s.root.isConnected=false;
 const input=s.d.el('rename input');s.d.document.activeElement=input;
 s.f.unmount();s.d.flush();assert.equal(s.d.document.activeElement,input);
 s=hookSetup({});const pane=s.d.el('pane');s.d.document.pane={querySelectorAll:selector=>selector.startsWith('[tabindex]')?[pane]:[]};
 s.f.render(s.props);s.root.isConnected=false;s.opener.isConnected=false;s.d.document.activeElement=s.d.document.body;
 s.f.unmount();s.d.flush();assert.equal(s.d.document.activeElement,pane);
 s=hookSetup({restore:false});s.f.render(s.props);s.root.isConnected=false;s.d.document.activeElement=s.d.document.body;
 s.f.unmount();s.d.flush();assert.equal(s.d.document.activeElement,s.d.document.body);
});

test('usePopup: outside mousedown and window blur close it; the trigger and inside clicks do not',()=>{
 const s=hookSetup({outside:true,blur:true,ignore:'.trigger'});
 s.f.render(s.props);
 const down=s.d.document.listeners.mousedown;
 const trigger=s.d.el('trigger');trigger.selector='.trigger';
 down({target:s.first});down({target:trigger});assert.deepEqual(s.closed,[]);
 down({target:s.d.el('elsewhere')});assert.deepEqual(s.closed,['close']);
 s.d.windowListeners.get('blur')();assert.deepEqual(s.closed,['close','close']);
 s.f.unmount();assert.equal(s.d.document.listeners.mousedown,undefined);assert.equal(s.d.windowListeners.get('blur'),undefined);
});

test('usePopup: modal Tab stays inside and typed keys do not bubble out',()=>{
 const s=hookSetup({modal:true});
 const {onKeyDown}=s.f.render(s.props);
 const key=(extra={})=>{const e={key:'a',shiftKey:false,prevented:false,stopped:false,preventDefault(){e.prevented=true;},stopPropagation(){e.stopped=true;},...extra};return e;};
 s.last.focus();let e=key({key:'Tab'});onKeyDown(e);
 assert.ok(e.prevented&&e.stopped);assert.equal(s.d.document.activeElement,s.first);
 e=key({key:'Tab',shiftKey:true});onKeyDown(e);assert.equal(s.d.document.activeElement,s.last);
 s.first.focus();e=key({key:'Tab'});onKeyDown(e);assert.ok(!e.prevented,'native Tab handles the middle');
 e=key({key:'Delete'});onKeyDown(e);assert.ok(e.stopped&&!e.prevented);
 s.f.unmount();
});

/** The app's 작업 확인 dialog with the real popup core: returns its <dialog> element and the keys usePopup saw. */
function confirmDialog(d){
 const core=loadCore(d),seen=[],exports={};
 const jsx=(type,props)=>({type,props});
 const hooks={useCallback:fn=>fn,useEffect:()=>{},useId:()=>'id',useRef:initial=>({current:initial}),useState:()=>['닫을까요?',()=>{}]};
 const source=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../src/components/useConfirm.tsx'),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 vm.runInNewContext(source,{exports,document:d.document,require:name=>name==='react'?hooks:name==='react-dom'?{createPortal:node=>node}
  :name==='./popupCore'?core:name==='./usePopup'?{usePopup:()=>({onKeyDown:e=>seen.push(e.key)})}:{jsx,jsxs:jsx}});
 const {confirmation}=exports.useConfirm('ink');
 return {dialog:confirmation.type(confirmation.props),seen,core};
}

test('작업 확인: ←/→ move between 취소 and 확인, wrapping; chords and other keys are left alone',()=>{
 const d=dom(),{dialog,seen,core}=confirmDialog(d);
 const row=d.el('row');row.selector='.app-confirm-actions';
 const cancel=d.el('취소',row),accept=d.el('확인',row);cancel.focusable=accept.focusable=true;
 const press=(key,target,extra={})=>{const e={key,target,prevented:false,preventDefault(){e.prevented=true;},...extra};dialog.props.onKeyDown(e);return e;};
 cancel.focus();
 assert.ok(press('ArrowRight',cancel).prevented);assert.equal(d.document.activeElement,accept);
 press('ArrowRight',accept);assert.equal(d.document.activeElement,cancel,'wraps past the last button');
 press('ArrowLeft',cancel);assert.equal(d.document.activeElement,accept,'wraps past the first button');
 press('ArrowDown',accept);assert.equal(d.document.activeElement,cancel);
 assert.ok(!press('ArrowRight',cancel,{shiftKey:true}).prevented);assert.equal(d.document.activeElement,cancel);
 assert.ok(!press('Enter',cancel).prevented,'Enter presses the focused button natively');
 // The heading or message is not in the button row.
 assert.ok(!press('ArrowRight',d.el('message')).prevented);assert.equal(d.document.activeElement,cancel);
 // Every key still goes on to usePopup, which keeps it from reaching the pane underneath.
 assert.deepEqual(seen,['ArrowRight','ArrowRight','ArrowLeft','ArrowDown','ArrowRight','Enter','ArrowRight']);
 assert.equal(core.arrowStep({key:'ArrowUp'}),-1);assert.equal(core.arrowStep({key:'Tab'}),0);
 assert.equal(core.arrowTarget([cancel],cancel,1),null,'a single button has nowhere to go');
});
