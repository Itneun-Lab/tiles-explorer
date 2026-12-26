const test=require('node:test');
const assert=require('node:assert/strict');
const {loadPure}=require('./helpers/hookFixture.cjs');
const {SeekController}=loadPure('../../../library/video-lib/src/lib/seekController.ts');

function setup(fast=false){
 let time=0,id=0,position=100;
 const tasks=new Map(),writes=[],display=[];
 const clock={now:()=>time,schedule(fn,delay){tasks.set(++id,{at:time+delay,fn});return id;},cancel:id=>tasks.delete(id)};
 const media={duration:1000,seeking:false,get currentTime(){return position;},set currentTime(value){writes.push({value,fast:false,at:time});position=value;media.seeking=true;}};
 if(fast)media.fastSeek=value=>{writes.push({value,fast:true,at:time});position=Math.floor(value/10)*10;media.seeking=true;};
 const seek=new SeekController(()=>media,clock,value=>display.push(value));
 const advance=delta=>{const end=time+delta;for(;;){const next=[...tasks].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>end)break;time=next[1].at;tasks.delete(next[0]);next[1].fn();}time=end;};
 const complete=()=>{media.seeking=false;seek.settled();};
 return {seek,media,writes,display,tasks,advance,complete};
}
test('first key is immediate; held keys accumulate while the decoder is seeking and finish at the latest target',()=>{
 const s=setup();s.seek.by(5,'ArrowRight');assert.equal(s.writes.length,1);
 for(let i=0;i<24;i++){s.advance(40);s.seek.by(5,'ArrowRight',true);}
 assert.equal(s.writes.length,1,'unfinished seek must not be restarted 24 times');
 assert.equal(s.display.at(-1),225);
 s.seek.release('ArrowRight');s.complete();
 assert.equal(s.writes.at(-1).value,225);assert.equal(s.writes.length,2);
 s.complete();assert.equal(s.seek.target,null);assert.equal(s.tasks.size,0);
});
test('held previews are throttled and releasing after fastSeek performs an exact final seek',()=>{
 const s=setup(true);s.seek.by(5,'ArrowRight');s.complete();
 s.advance(20);s.seek.by(5,'ArrowRight',true);s.complete();assert.equal(s.writes.length,1);
 s.advance(80);assert.equal(s.writes.at(-1).fast,true);s.complete();
 s.advance(10);s.seek.by(5,'ArrowRight',true);s.seek.by(5,'ArrowRight',true);
 s.seek.release('ArrowRight');assert.equal(s.writes.at(-1).value,120);assert.equal(s.writes.at(-1).fast,false);
 s.complete();assert.equal(s.seek.target,null);
});
test('direction reversal, boundaries, and independent discrete presses use the intended position',()=>{
 const s=setup();s.seek.by(30,'ArrowRight');s.seek.by(-10,'ArrowLeft',true);
 s.seek.release('ArrowRight');s.seek.release('ArrowLeft');s.complete();assert.equal(s.writes.at(-1).value,120);s.complete();
 s.seek.by(-9999);s.complete();assert.equal(s.media.currentTime,0);
 s.seek.by(-5);assert.equal(s.seek.target,null);
 s.seek.by(9999);s.complete();assert.equal(s.media.currentTime,1000);
});
test('fallback polling, missing fastSeek and a throwing fastSeek still reach the exact target',()=>{
 for(const throws of [false,true]){
  const s=setup();if(throws)s.media.fastSeek=()=>{throw Error('unsupported');};
  s.seek.by(5,'ArrowRight');s.advance(100);s.seek.by(5,'ArrowRight',true);
  s.media.seeking=false;s.advance(100);
  assert.equal(s.writes.at(-1).value,110);assert.equal(s.writes.at(-1).fast,false);
  s.seek.release('ArrowRight');s.media.seeking=false;s.advance(100);assert.equal(s.seek.target,null);
 }
});
test('absolute scrubbing keeps only the newest target and cancel prevents queued work touching another video',()=>{
 const s=setup(true);s.seek.to(200,'pointer');s.seek.to(400,'pointer',true);s.seek.to(600,'pointer',true);
 s.seek.release('pointer');s.complete();assert.equal(s.writes.at(-1).value,600);
 s.seek.cancel();const count=s.writes.length;s.advance(1000);s.complete();assert.equal(s.writes.length,count);assert.equal(s.seek.target,null);
});
test('unknown duration and invalid inputs never issue media seeks',()=>{
 const s=setup();for(const duration of [0,NaN,Infinity]){s.media.duration=duration;s.seek.by(5,'ArrowRight');}
 s.media.duration=1000;s.seek.to(NaN);s.seek.by(Infinity);assert.equal(s.writes.length,0);
});
test('continuous key repeats cannot postpone fallback polling when a seeked event is missing',()=>{
 const s=setup();s.seek.by(5,'ArrowRight');
 s.advance(40);s.seek.by(5,'ArrowRight',true);s.media.seeking=false;
 s.advance(40);s.seek.by(5,'ArrowRight',true);
 s.advance(20);assert.equal(s.writes.length,2);assert.equal(s.writes.at(-1).value,115);
 s.seek.cancel();
});
