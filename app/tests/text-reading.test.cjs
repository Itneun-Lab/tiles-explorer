const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find}=require('./helpers/hookFixture.cjs');
function setup(viewerControls=true,localStorage){
 const listeners=new Map(),events=[];const toc=[];
 const scroll={addEventListener(type,fn,options){listeners.set(type,fn);events.push(options);},removeEventListener(type,fn){if(listeners.get(type)===fn)listeners.delete(type);}};
 const f=fixture('../../../library/markdown-lib/src/components/Preview.tsx',{
  '../hooks/useMarkdown':{useMarkdown:()=>({html:'<pre><code>fixture</code></pre>',toc})},
  'highlight.js/styles/github-dark.css':{},
 },{window:{setTimeout,clearTimeout},...(localStorage?{localStorage}:{})});
 const render=()=>f.render({content:'fixture',onTocChange(){},viewerControls},tree=>{find(tree,n=>n.props?.className==='mk-preview-scroll').props.ref.current=scroll;});
 render();return{f,listeners,events,tree:()=>render(),wheel(deltaY,ctrlKey=true){let consumed=0;listeners.get('wheel')?.({deltaY,ctrlKey,preventDefault(){consumed++;},stopPropagation(){}});return consumed;}};
}
test('reading Ctrl+wheel uses nonpassive listener, accumulates fast input and clamps to 50–300%',async()=>{
 const s=setup();assert.equal(s.events[0].passive,false);
 assert.equal(s.wheel(-100,false),0);assert.equal(s.wheel(0),0);assert.equal(s.wheel(NaN),0);
 for(let i=0;i<3;i++)s.wheel(-100);await s.f.settle();let tree=s.tree();
 const reset=tree=>find(tree,n=>n.props?.['aria-label']==='텍스트 배율 초기화');
 assert.equal(reset(tree).props.children[0],130);
 for(let i=0;i<100;i++)s.wheel(-1);await s.f.settle();tree=s.tree();assert.equal(reset(tree).props.children[0],300);
 assert.equal(find(tree,n=>n.props?.['aria-label']==='텍스트 확대').props.disabled,true);
 for(let i=0;i<100;i++)s.wheel(1);await s.f.settle();tree=s.tree();assert.equal(reset(tree).props.children[0],50);
 reset(tree).props.onClick();await s.f.settle();assert.equal(reset(s.tree()).props.children[0],100);
 s.f.unmount();assert.equal(s.listeners.size,0);
});
test('turning wrap off is remembered for files opened afterwards',async()=>{
 const store=new Map(),storage={getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v))};
 {
  const a=setup(true,storage);find(a.tree(),n=>n.props?.['aria-label']==='자동 줄바꿈').props.onClick();await a.f.settle();
  assert.equal(store.get('mk.readingWrap'),'0');
  const b=setup(true,storage);assert.doesNotMatch(b.tree().props.className,/mk-reading-wrap/);
  find(b.tree(),n=>n.props?.['aria-label']==='자동 줄바꿈').props.onClick();await b.f.settle();assert.equal(store.get('mk.readingWrap'),'1');
  a.f.unmount();b.f.unmount();
 }
});
test('long lines wrap by default; wrap and font scale belong to one reading instance; editing preview does not intercept wheel',async()=>{
 const a=setup(),b=setup(),editor=setup(false);
 assert.equal(editor.listeners.size,0);assert.equal(find(editor.tree(),n=>n.props?.['aria-label']==='자동 줄바꿈'),null);
 assert.match(a.tree().props.className,/mk-reading-wrap/);
 const wrap=find(a.tree(),n=>n.props?.['aria-label']==='자동 줄바꿈');assert.equal(wrap.props['aria-pressed'],true);
 wrap.props.onClick();a.wheel(-1);await a.f.settle();
 assert.doesNotMatch(a.tree().props.className,/mk-reading-wrap/);assert.match(b.tree().props.className,/mk-reading-wrap/);
 assert.equal(find(b.tree(),n=>n.props?.['aria-label']==='텍스트 배율 초기화').props.children[0],100);
 a.f.unmount();b.f.unmount();editor.f.unmount();
});
