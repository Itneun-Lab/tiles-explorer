const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),ts=require('typescript');
function setup(initial){
 let value=initial,fail=false;const events=new Map(),writes=[];
 const exports={};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../../library/video-lib/src/lib/seekPreferences.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{
  exports,localStorage:{getItem(){if(fail)throw Error('blocked');return value??null;},setItem(key,next){if(fail)throw Error('quota');writes.push({key,next});value=next;}},
  window:{addEventListener:(type,handler)=>events.set(type,handler),removeEventListener:type=>events.delete(type)},
 });
 return {prefs:exports,events,writes,setValue:next=>{value=next;},fail:()=>{fail=true;}};
}
test('seek intervals restore validated settings and reject corrupt or unsupported stored values',()=>{
 assert.equal(setup('30').prefs.getSeekStep(),30);
 for(const value of [null,'','0','-1','Infinity','5px','120','1.5','__proto__'])assert.equal(setup(value).prefs.getSeekStep(),5);
});
test('all player instances receive interval changes, save once, and detach storage listeners',()=>{
 const s=setup('5'),a=[],b=[];
 const ua=s.prefs.subscribeSeekStep(v=>a.push(v)),ub=s.prefs.subscribeSeekStep(v=>b.push(v));
 s.prefs.setSeekStep(15);s.prefs.setSeekStep(15);s.prefs.setSeekStep(NaN);
 assert.deepEqual(a,[5,15]);assert.deepEqual(b,[5,15]);assert.equal(s.writes.length,1);assert.equal(s.writes[0].next,'15');
 ua();assert.equal(s.events.size,1);ub();assert.equal(s.events.size,0);
});
test('external changes and reopening after a period without players use the saved interval',()=>{
 const s=setup('5'),values=[];const unsubscribe=s.prefs.subscribeSeekStep(v=>values.push(v));
 s.setValue('60');s.events.get('storage')({key:'vl-seek-step-v1'});assert.equal(values.at(-1),60);
 s.setValue(null);s.events.get('storage')({key:null});assert.equal(values.at(-1),5);
 unsubscribe();s.setValue('2');assert.equal(s.prefs.getSeekStep(),2);
});
test('blocked storage preserves the current session preference without crashing',()=>{
 const s=setup('5');s.fail();s.prefs.setSeekStep(10);
 const values=[],off=s.prefs.subscribeSeekStep(v=>values.push(v));assert.deepEqual(values,[10]);off();
 assert.equal(s.prefs.getSeekStep(),10);
});
