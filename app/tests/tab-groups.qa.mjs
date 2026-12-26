import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

export async function runTabGroupsQA(page,orientation,output){
 const {command:c,evaluate:e}=page;
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const assert=(value,message)=>{if(!value)throw Error(message);};
 const wait=async expression=>{for(let i=0;i<80;i++){if(await e(expression))return;await pause(50);}throw Error('Timed out: '+expression);};
 const point=async(selector,fraction=.5)=>e(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error('Missing ${selector}');el.scrollIntoView({block:'nearest',inline:'nearest'});const r=el.getBoundingClientRect();const x=r.left+r.width*${orientation==='horizontal'?fraction:.5},y=r.top+r.height*${orientation==='vertical'?fraction:.5};if(!r.width||!r.height||!el.contains(document.elementFromPoint(x,y)))throw Error('Clipped target: '+el.outerHTML);return{x,y};})()`);
 const shot=async name=>{if(output){const image=await c('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});writeFileSync(join(output,`tab-groups-${orientation}-${name}.png`),Buffer.from(image.data,'base64'));}};
 const tab=id=>`[data-tab-id="${id}"]`;
 const group=id=>`.tab-group:has([data-tab-id="${id}"]) .tab-group-header`;
 async function drag(source,target,fraction=.5,onHover){
  const from=await point(source),to=await point(target,fraction),start=page.events.length;
  await c('Input.dispatchMouseEvent',{type:'mouseMoved',...from});
  await c('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',buttons:1,clickCount:1});
  for(let i=1;i<=5;i++)await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+12*i,y:from.y+2*i,button:'left',buttons:1});
  let data;
  for(let i=0;i<40&&!data;i++){data=page.events.slice(start).find(event=>event.method==='Input.dragIntercepted')?.params.data;if(!data)await pause(50);}
  assert(data,'Trusted browser drag did not start');
  assert(data.items.some(item=>item.mimeType==='application/x-tiles-tab'),'Missing internal tab drag data');
  await c('Input.dispatchDragEvent',{type:'dragEnter',...to,data});
  await c('Input.dispatchDragEvent',{type:'dragOver',...to,data});
  if(onHover){await pause(60);await onHover();}
  await c('Input.dispatchDragEvent',{type:'drop',...to,data});
  await c('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left',buttons:0,clickCount:1});
  await pause(80);
 }
 await wait('Boolean(window.tabGroupQA?.state)&&document.querySelectorAll(".tab-item").length===5');
 await c('Input.setInterceptDrags',{enabled:true});
 try{
  await shot('initial');
  // Crossing the small gaps between rows (or hovering the dragged tab) must not move the marker elsewhere.
  {
   const from=await point(tab('t0')),start=page.events.length;
   await c('Input.dispatchMouseEvent',{type:'mouseMoved',...from});
   await c('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',buttons:1,clickCount:1});
   for(let i=1;i<=5;i++)await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+12*i,y:from.y+2*i,button:'left',buttons:1});
   let data;for(let i=0;i<40&&!data;i++){data=page.events.slice(start).find(ev=>ev.method==='Input.dragIntercepted')?.params.data;if(!data)await pause(50);}
   assert(data,'Trusted browser drag did not start');
   const vertical=orientation==='vertical';
   const gaps=await e(`(()=>{const v=${vertical},a=document.querySelector('[data-root-before="t2"]').getBoundingClientRect(),b=document.querySelector('[data-tab-id="t2"]').getBoundingClientRect(),c=document.querySelector('[data-tab-id="t3"]').getBoundingClientRect(),d=document.querySelector('[data-tab-id="t4"]').getBoundingClientRect(),s=document.querySelector('[data-tab-id="t0"]').getBoundingClientRect();
     const mid=(p,q)=>v?{x:p.left+p.width/2,y:(p.bottom+q.top)/2}:{x:(p.right+q.left)/2,y:p.top+p.height/2};
     const at=(r,k)=>v?{x:r.left+r.width/2,y:r.top+r.height*k}:{x:r.left+r.width*k,y:r.top+r.height/2};return{low:at(b,.75),high:at(b,.25),strip:mid(a,b),stripGap:v?b.top-a.bottom:b.left-a.right,group:mid(c,d),groupGap:v?d.top-c.bottom:d.left-c.right,self:{x:s.left+s.width/2,y:s.top+s.height/2}};})()`);
   const markers=()=>e(`[...document.querySelectorAll('[data-drop]')].map(el=>(el.dataset.tabId||el.dataset.rootBefore)+':'+el.dataset.drop).join(',')`);
   const hover=async at=>{for(let k=0;k<3;k++){await c('Input.dispatchDragEvent',{type:'dragOver',x:at.x,y:at.y,data});await pause(40);}return markers();};
   await c('Input.dispatchDragEvent',{type:'dragEnter',...gaps.strip,data});
   if(gaps.stripGap>=1){const m=await hover(gaps.strip);assert(m==='t2:before','strip gap must mark the nearest boundary, got '+m);}
   const over=await hover({x:gaps.self.x,y:gaps.self.y});assert(over==='','hovering the dragged tab must clear the marker, got '+over);
   // Either side of one slot (after t2 / before the next item) draws the same single bar on the boundary.
   {const low=await hover(gaps.low),high=await hover(gaps.high);assert(low==='t3:before'&&high==='t2:before','root slots must render as one boundary bar, got '+low+' / '+high);}
   if(gaps.groupGap>=1){const m=await hover(gaps.group);assert(m==='t4:before','group gap must mark the nearest row, got '+m);}
   await c('Input.dispatchDragEvent',{type:'dragCancel',...gaps.strip,data}).catch(()=>{});
   await c('Input.dispatchMouseEvent',{type:'mouseReleased',...gaps.strip,button:'left',buttons:0,clickCount:1});
   await pause(80);
   assert(await e('tabGroupQA.state.tabs.map(tab=>tab.id).join(",")==="t0,t1,t2,t3,t4"'),'Cancelled gap drag changed the tab order');
  }
  await drag(tab('t2'),group('t0'));await wait('tabGroupQA.state.tabs.find(tab=>tab.id==="t2").groupId==="g1"');
  await drag(tab('t2'),'[data-root-before="t3"]');await wait('!tabGroupQA.state.tabs.find(tab=>tab.id==="t2").groupId');
  await drag(group('t3'),'[data-root-before="t0"]');await wait('tabGroupQA.state.tabs.map(tab=>tab.id).join(",")==="t3,t4,t0,t1,t2"');
  const toggle='.tab-group-toggle[aria-label^="미디어 정리"]',p=await point(toggle);
  await c('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:1});
  await c('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount:1});
  await wait('tabGroupQA.state.groups.find(group=>group.id==="g2").collapsed');
  // The end gap grows to fill the rail; its drop marker must stay a thin bar, not paint the whole gap.
  let endMarker;
  await drag('.tab-group-header:has(.tab-group-toggle[aria-label^="미디어 정리"])','[data-root-before="end"]',.5,async()=>{const axis=orientation==='vertical'?'height':'width';endMarker=await e(`(()=>{const el=document.querySelector('[data-root-before="end"]'),m=getComputedStyle(el,'::after'),r=el.getBoundingClientRect();return{active:el.dataset.drop==='before',gap:r.${axis},thickness:parseFloat(m.${axis})};})()`);await shot('end-drop-hover');});
  assert(endMarker?.active,'end drop target must be active while hovering the empty gap');
  assert(endMarker.thickness<=6,'end drop marker must be a thin bar, got '+JSON.stringify(endMarker));
  await wait('tabGroupQA.state.tabs.map(tab=>tab.id).join(",")==="t0,t1,t2,t3,t4"');
  await drag(tab('t1'),tab('t0'),.2);await wait('tabGroupQA.state.tabs.map(tab=>tab.id).join(",")==="t1,t0,t2,t3,t4"');
  assert(await e('!document.querySelector(".tab-ungroup-drop")&&document.querySelectorAll(".tab-group-folder").length===2'),'Legacy control or missing folder icons');
  if(orientation==='vertical')assert(await e('document.querySelector(".tab-group-children .tab-item").getBoundingClientRect().left-document.querySelector(".tab-group-header").getBoundingClientRect().left>=28'),'Group row indentation too small');
  // Hovering the dragged group's own header after another target must clear the marker.
  {
   const from=await point(group('t0')),start=page.events.length;
   await c('Input.dispatchMouseEvent',{type:'mouseMoved',...from});
   await c('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',buttons:1,clickCount:1});
   for(let i=1;i<=5;i++)await c('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+12*i,y:from.y+2*i,button:'left',buttons:1});
   let data;for(let i=0;i<40&&!data;i++){data=page.events.slice(start).find(ev=>ev.method==='Input.dragIntercepted')?.params.data;if(!data)await pause(50);}
   assert(data,'Trusted group drag did not start');
   const markers=()=>e(`[...document.querySelectorAll('[data-drop],[data-drop-inside]')].map(el=>(el.dataset.tabId||el.dataset.rootBefore||'group')+':'+(el.dataset.drop||'inside')).join(',')`);
   const hover=async at=>{for(let k=0;k<3;k++){await c('Input.dispatchDragEvent',{type:'dragOver',...at,data});await pause(40);}return markers();};
   const other=await point(tab('t2')),own=await point(group('t0'));
   await c('Input.dispatchDragEvent',{type:'dragEnter',...other,data});
   assert(await hover(other)!=='','hovering another tab must show a marker');
   const self=await hover(own);assert(self==='','hovering the dragged group header must clear the marker, got '+self);
   await c('Input.dispatchDragEvent',{type:'dragCancel',...own,data}).catch(()=>{});
   await c('Input.dispatchMouseEvent',{type:'mouseReleased',...own,button:'left',buttons:0,clickCount:1});await pause(80);
   assert(await e('tabGroupQA.state.tabs.map(tab=>tab.id).join(",")==="t1,t0,t2,t3,t4"'),'cancelled self-hover changed the order');
  }
  if(orientation==='vertical'){
   // The rail's top "+" inserts at the top (it used to send the tab to the end).
   await drag(tab('t2'),'.workspace-add');
   await wait('tabGroupQA.state.tabs.map(tab=>tab.id).join(",")==="t2,t1,t0,t3,t4"');
   assert(await e('!tabGroupQA.state.tabs.find(tab=>tab.id==="t2").groupId'),'top insert must stay at root level');
  }else{
   // An overflowing horizontal strip scrolls sideways with the ordinary vertical wheel.
   await c('Emulation.setDeviceMetricsOverride',{width:420,height:700,deviceScaleFactor:1,mobile:false});await pause(150);
   const strip=await e(`(()=>{const s=document.querySelector('.tab-strip');s.scrollLeft=0;const r=s.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,overflow:s.scrollWidth>s.clientWidth};})()`);
   assert(strip.overflow,'narrow viewport must overflow the strip');
   await c('Input.dispatchMouseEvent',{type:'mouseWheel',x:strip.x,y:strip.y,deltaX:0,deltaY:240});await pause(150);
   const scrolled=await e(`document.querySelector('.tab-strip').scrollLeft`);
   assert(scrolled>0,'vertical wheel must scroll the horizontal strip, got '+scrolled);
   await c('Emulation.setDeviceMetricsOverride',{width:1600,height:1100,deviceScaleFactor:1,mobile:false});await pause(100);
  }
  assert(await e('tabGroupQA.forbidden.length===0'),'Unexpected native actions');
  await shot('finished');
  return {passed:true,orientation,realBrowserDrag:true,groupMove:true,ungroup:true,collapsedGroupMove:true};
 }finally{await c('Input.setInterceptDrags',{enabled:false});}
}
