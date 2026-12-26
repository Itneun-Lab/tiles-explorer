const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture,find}=require('./helpers/hookFixture.cjs');
const {noteStoreFixture}=require('./helpers/noteStoreFixture.cjs');
const skip=require('./helpers/standaloneLib.cjs').withoutLib('note-lib');
const note=id=>({id,title:id,content:`content ${id}`,color:'yellow',createdMs:1,modifiedMs:1});
const initial=()=>new Map([['nt-notes-v1',JSON.stringify([note('a'),note('b')])]]);
function pane(imports,crypto={}) {
 const events={addEventListener(){},removeEventListener(){}};
 const f=fixture('../../../library/note-lib/src/components/NoteApp.tsx',{
  '../state/noteStore':imports,'./TitleBar':{default:'title'},'./MasterPasswordDialog':{default:'password-dialog'},'../crypto/crypto':crypto,
 },{window:events,document:events});
 const root=f.render({theme:'ink'});f.unmount();f.useComponent(root.type);f.render({theme:'ink'});return f;
}
const edit=tree=>find(tree,n=>n.props?.className==='nt-title-input');
const item=(tree,id)=>find(tree,n=>n.props?.className?.startsWith('nt-item')&&n.key===id);

test('two mounted instances delete and edit within the debounce interval without resurrecting notes',{skip},async()=>{
 const storage=initial(),store=noteStoreFixture(storage),a=pane(store),b=pane(store);
 let at=await a.settle(),bt=await b.settle();item(bt,'b').props.onClick();bt=await b.settle();
 const staleEdit=edit(bt).props.onChange;
 let remove=find(item(at,'a'),n=>n.props?.className==='nt-item-delete');remove.props.onClick({stopPropagation(){}});
 at=await a.settle();find(item(at,'a'),n=>n.props?.className==='nt-item-delete').props.onClick({stopPropagation(){}});
 await staleEdit({target:{value:'B edited'}});
 a.unmount();b.unmount();
 const saved=JSON.parse(storage.get(store.key));assert.equal(saved.notes.length,1);assert.equal(saved.notes[0].id,'b');assert.equal(saved.notes[0].title,'B edited');
 assert.equal(storage.has('nt-notes-v1'),false,'legacy plaintext is removed only after successful migration');
});

test('a stale plaintext callback cannot undo a lock performed by another instance',{skip},async()=>{
 const storage=initial(),store=noteStoreFixture(storage),a=pane(store),b=pane(store);await a.settle();const bt=await b.settle();
 const original=store.noteStore.getSnapshot().notes[0];
 assert.equal(store.noteStore.compareNote(original,null,{locked:true,title:'',content:'',enc:{data:'encrypted'}}),true);
 await edit(bt).props.onChange({target:{value:'stale plaintext'}});a.unmount();b.unmount();
 const saved=JSON.parse(storage.get(store.key)).notes.find(n=>n.id==='a');assert.equal(saved.locked,true);assert.equal(saved.title,'');assert.equal(saved.enc.data,'encrypted');
});

test('late crypto cannot revive deletion or overwrite another encrypted revision',{skip},()=>{
 const storage=initial(),{noteStore:s,key}=noteStoreFixture(storage),stop=s.subscribe(()=>{});
 const old=s.getSnapshot().notes[0];s.update(notes=>notes.filter(n=>n.id!==old.id),true);
 assert.equal(s.compareNote(old,null,{locked:true,enc:{data:'late'}}),false);
 assert.equal(JSON.parse(storage.get(key)).notes.some(n=>n.id===old.id),false);
 const other=s.getSnapshot().notes[0];s.compareNote(other,null,{locked:true,enc:{data:'new'}});
 assert.equal(s.compareNote(other,null,{locked:false,title:'old'}),false);assert.equal(s.getSnapshot().notes[0].enc.data,'new');stop();
});

test('pending crypto retains writer ownership after the last instance unmounts',{skip},()=>{
 const storage=initial(),{noteStore:s,key}=noteStoreFixture(storage),stop=s.subscribe(()=>{});
 const old=s.getSnapshot().notes[0],done=s.hold();stop();assert.equal(s.getSnapshot().writable,true);
 assert.equal(s.compareNote(old,null,{locked:true,title:'',content:'',enc:{data:'last'}}),true);done();
 assert.equal(JSON.parse(storage.get(key)).notes[0].enc.data,'last');assert.equal(s.getSnapshot().writable,false);
});

test('independent documents use one writer and readers can take ownership after release',{skip},()=>{
 const storage=initial();let owner=false;
 const lease=acquired=>{const allowed=!owner;if(allowed)owner=true;acquired(allowed);return()=>{if(allowed)owner=false;};};
 const {noteStore:a,key}=noteStoreFixture(storage,lease),{noteStore:b}=noteStoreFixture(storage,lease);
 const stopA=a.subscribe(()=>{}),stopB=b.subscribe(()=>{});assert.equal(b.getSnapshot().writable,false);
 assert.equal(b.update(()=>[],true),false);a.update(notes=>notes.filter(n=>n.id!=='a'),true);b.refresh();assert.equal(b.getSnapshot().notes.length,1);
 stopA();b.retryWriter();assert.equal(b.getSnapshot().writable,true);b.update(notes=>notes.map(n=>({...n,title:'reader now writes'})),true);
 assert.equal(JSON.parse(storage.get(key)).notes[0].title,'reader now writes');stopB();
});

test('password and ciphertext persist atomically; quota failure keeps the previous key and data',{skip},()=>{
 const storage=initial(),{noteStore:s,key}=noteStoreFixture(storage),stop=s.subscribe(()=>{});
 const before=s.getSnapshot();const meta={id:'new key'};
 assert.equal(s.changeMaster(before.notes,null,meta,before.notes.map(n=>({...n,locked:true,enc:{data:'new cipher'},title:'',content:''}))),true);
 const saved=storage.get(key),snapshot=s.getSnapshot();storage.set=()=>{throw Error('quota');};
 assert.equal(s.changeMaster(snapshot.notes,meta,{id:'another key'}),false);assert.equal(storage.get(key),saved);assert.equal(s.getSnapshot().masterMeta,meta);assert.match(s.getSnapshot().error,/저장 실패/);stop();
});

test('corrupt storage is not replaced with an empty list',{skip},()=>{
 const storage=new Map([['nt-store-v2','{broken']]),{noteStore:s,key}=noteStoreFixture(storage),stop=s.subscribe(()=>{});
 assert.equal(s.update(()=>[],true),false);assert.equal(storage.get(key),'{broken');stop();
});

test('a lock completing after deletion cannot resurrect a note through the actual component callback',{skip},async()=>{
 const storage=initial();storage.set('nt-master-v1','{}');const store=noteStoreFixture(storage);
 let resolve;const encrypted=new Promise(done=>resolve=done);
 const a=pane(store,{unlockMaster:async()=>({}),encryptNote:()=>encrypted,decryptNote:async()=>({title:'plain',content:'plain'})}),b=pane(store);
 let at=await a.settle(),bt=await b.settle();
 find(at,n=>n.props?.className?.startsWith('nt-lock-toggle')).props.onClick();at=await a.settle();
 const running=find(at,n=>n.type==='password-dialog').props.onSubmit('password');await a.settle();
 find(item(bt,'a'),n=>n.props?.className==='nt-item-delete').props.onClick({stopPropagation(){}});bt=await b.settle();
 find(item(bt,'a'),n=>n.props?.className==='nt-item-delete').props.onClick({stopPropagation(){}});
 resolve({data:'late encrypted'});await running;a.unmount();b.unmount();
 assert.equal(JSON.parse(storage.get(store.key)).notes.some(n=>n.id==='a'),false);
});

test('production Web Locks adapter serializes writer documents and releases the browser lease',{skip},async()=>{
 const storage=initial();let held=false;
 const navigator={locks:{request(name,options,callback){
  assert.equal(name,'tiles-note-store-writer');assert.equal(options.ifAvailable,true);
  if(held)return Promise.resolve(callback(null));held=true;
  return Promise.resolve().then(()=>callback({name})).finally(()=>{held=false;});
 }}};
 const {noteStore:a}=noteStoreFixture(storage,null,{navigator}),{noteStore:b}=noteStoreFixture(storage,null,{navigator});
 const stopA=a.subscribe(()=>{});await new Promise(setImmediate);const stopB=b.subscribe(()=>{});await new Promise(setImmediate);
 assert.equal(a.getSnapshot().writable,true);assert.equal(b.getSnapshot().writable,false);
 stopA();await new Promise(setImmediate);b.retryWriter();await new Promise(setImmediate);assert.equal(b.getSnapshot().writable,true);stopB();
});

test('password rotation computed from an old list cannot overwrite a concurrent edit',{skip},()=>{
 const storage=initial(),{noteStore:s,key}=noteStoreFixture(storage),stop=s.subscribe(()=>{}),old=s.getSnapshot();
 s.update(notes=>notes.map(n=>n.id==='b'?{...n,title:'concurrent'}:n),true);
 assert.equal(s.changeMaster(old.notes,old.masterMeta,{id:'obsolete key'}),false);
 const saved=JSON.parse(storage.get(key));assert.equal(saved.masterMeta,null);assert.equal(saved.notes.find(n=>n.id==='b').title,'concurrent');stop();
});
