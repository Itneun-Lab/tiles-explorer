import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

// Every sample on the icon sheet is drawn as the kind lib/fileKinds.ts assigns, in both themes, and
// the sheet is saved as pictures (BROWSER_QA_OUTPUT) for a person to look at.
export async function runFileIconsQA(page,output){
 const {evaluate:e,command:c}=page;
 for(let i=0;i<100&&!(await e('Boolean(window.iconSheet)&&document.querySelectorAll("[data-sample]").length>0'));i++)await new Promise(r=>setTimeout(r,50));
 const result=await e(`(()=>{
  const rows=[...document.querySelectorAll('[data-sample]')];
  const wrong=rows.filter(row=>[...row.querySelectorAll('svg')].some(svg=>svg.dataset.fileKind!==row.dataset.kind)).map(row=>row.dataset.sample);
  const empty=rows.filter(row=>[...row.querySelectorAll('svg')].some(svg=>{const r=svg.getBoundingClientRect();return !r.width||!r.height;})).map(row=>row.dataset.sample);
  return {rows:rows.length,samples:window.iconSheet.samples.length,wrong,empty};
 })()`);
 const shots=[];
 if(output){
  await c('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  const height=await e('document.documentElement.scrollHeight');
  const png=await c('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:1600,height,scale:1}});
  writeFileSync(join(output,'file-icons-sheet.png'),Buffer.from(png.data,'base64'));shots.push('file-icons-sheet.png');
  // The first rows at twice the size, for the 16 px icons.
  const zoom=await c('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:800,height:420,scale:2}});
  writeFileSync(join(output,'file-icons-zoom.png'),Buffer.from(zoom.data,'base64'));shots.push('file-icons-zoom.png');
 }
 return {passed:result.rows===result.samples*2&&!result.wrong.length&&!result.empty.length,...result,shots};
}
