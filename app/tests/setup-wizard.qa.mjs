import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

// Setup wizard over the real App (workspace-v2 host, no native access).
export async function runSetupWizardQA(page,url,output) {
  const {command:c,evaluate:e}=page;
  const assert=(value,message)=>{if(!value)throw Error(message);};
  const pause=(ms=100)=>new Promise(resolve=>setTimeout(resolve,ms));
  async function wait(expression){for(let i=0;i<150;i++){if(await e(`Boolean(${expression})`))return;await pause();}throw Error('Timeout: '+expression);}
  async function key(key,code,shift=false){const modifiers=shift?8:0;await c('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:code,modifiers});await c('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:code,modifiers});await pause(60);}
  async function shot(name){if(output){const png=await c('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});writeFileSync(join(output,name+'.png'),Buffer.from(png.data,'base64'));}}
  const wizardButton=label=>`[...document.querySelectorAll('.setup-wizard button')].find(b=>b.textContent.trim().startsWith(${JSON.stringify(label)}))`;
  const press=async label=>{assert(await e(`Boolean(${wizardButton(label)})`),'No wizard button: '+label);await e(`${wizardButton(label)}.click();true`);await pause();};
  const prefs=`JSON.parse(localStorage.getItem('tiles-explorer:explorerPreferences')||'{}')`;
  const flag=`localStorage.getItem('tiles-explorer:setupWizard')`;
  const active=`document.querySelector('.tab-content[data-active="true"]')`;
  const base=url.split('?')[0];
  const checks=[];

  // 1. First run: no saved workspace → the wizard opens by itself and remembers it is unfinished.
  await c('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await c('Page.navigate',{url:base+'?setup=fresh'});await c('Page.bringToFront');
  await wait(`document.querySelector('.setup-wizard[open]')`);
  assert(await e(`${flag}==='pending'`),'First run must mark the wizard pending');
  checks.push('fresh run opens');

  // 2. Unfinished wizard over a workspace with explorers.
  await c('Page.navigate',{url:base+'?setup=pending&theme=ink'});await c('Page.bringToFront');
  await wait(`document.querySelector('.setup-wizard[open]')&&${active}?.querySelectorAll('.fe-list-row').length>=4`);
  await pause(300);
  const placed=await e(`(()=>{const d=document.querySelector('.setup-wizard'),r=d.getBoundingClientRect(),rail=(document.querySelector('.tab-rail-dock')??document.querySelector('.tab-bar')).getBoundingClientRect();
    const firstTree=${active}.querySelector('.pane-cell .fe-tree, .pane-cell .fe-sidebar')?.getBoundingClientRect();
    return {modal:d.matches(':modal'),backdrop:getComputedStyle(d,'::backdrop').backgroundColor,right:innerWidth-r.right,bottom:innerHeight-r.bottom,width:r.width,left:r.left,railRight:rail.right,treeRight:firstTree?.right??null,
      focus:d.contains(document.activeElement)&&document.activeElement.getAttribute('aria-pressed')==='true',title:document.querySelector('#setup-wizard-title').textContent,progress:d.querySelector('.setup-wizard-progress').textContent}})()`);
  assert(placed.modal,'Wizard must be modal: '+JSON.stringify(placed));
  assert(/rgba\(0, 0, 0, 0\)|transparent/.test(placed.backdrop),'Backdrop must not darken the app: '+placed.backdrop);
  assert(Math.abs(placed.right-16)<=2&&Math.abs(placed.bottom-16)<=2&&placed.width<=361,'Wizard must sit bottom-right, 360px wide: '+JSON.stringify(placed));
  assert(placed.railRight<placed.left&&(placed.treeRight===null||placed.treeRight<placed.left),'Wizard must not cover the tab rail or the first folder tree: '+JSON.stringify(placed));
  assert(placed.focus,'Focus starts on the selected theme');
  assert(placed.title==='화면 테마'&&placed.progress.includes('1/4'),'Step 1: '+JSON.stringify(placed));
  await shot('setup-wizard-1-theme');

  // 3. Every choice changes the real app at once.
  await e(`[...document.querySelectorAll('.setup-wizard .theme-card')].find(b=>b.textContent.includes('기본 라이트')).click();true`);
  await wait(`document.querySelector('.app-shell').dataset.theme==='classic-light'&&document.querySelector('.setup-wizard').dataset.theme==='classic-light'`);
  await press('다음');
  await wait(`document.querySelector('#setup-wizard-title').textContent==='배치'`);
  assert(await e(`!document.querySelector('.setup-wizard').textContent.includes('폴더 탐색기 칸에서 차이가 보여요')`),'No explorer hint when explorers are shown');
  await press('컴팩트');
  await wait(`${active}.querySelector('.fe-quickbar')&&!${active}.querySelector('.fe-tree-node')&&${prefs}.navigation==='compact'`);
  await press('가로');
  await wait(`document.querySelector('.app-workspace.tabs-horizontal')&&localStorage.getItem('tiles-explorer:tabOrientation')==='horizontal'`);
  await pause(300);await shot('setup-wizard-2-layout');
  await press('다음');
  await press('간결');
  await wait(`${active}.querySelector('.fe-root[data-density="compact"]')`);
  assert(await e(`[...document.querySelectorAll('.setup-wizard .scale-btn')].map(b=>b.textContent).join()==='85%,90%,100%,110%,125%'`),'Scale choices are 85–125%');
  await press('125%');
  await wait(`document.documentElement.style.getPropertyValue('--ui-zoom')==='1.25'&&localStorage.getItem('tiles-explorer:uiScale')==='1.25'`);
  assert(await e(`!document.querySelector('.scale-revert-bar')`),'No confirm bar for wizard scale');
  const zoomed=await e(`(()=>{const r=document.querySelector('.setup-wizard').getBoundingClientRect();return {right:innerWidth-r.right,width:r.width};})()`);
  assert(Math.abs(zoomed.right-16)<=2&&zoomed.width<=361,'Wizard is not scaled with the app: '+JSON.stringify(zoomed));
  await shot('setup-wizard-3-display');
  await press('다음');
  await press('숨김 파일 표시');
  await wait(`${prefs}.showHidden===true`);
  assert(await e(`document.querySelector('.setup-wizard').textContent.includes('설정 창(톱니)에서 언제든 바꿀 수 있어요')&&Boolean(${wizardButton('완료')})`),'Last step shows the hint and 완료');
  await shot('setup-wizard-4-files');
  checks.push('choices apply at once');

  // 4. Keyboard: Tab and Shift+Tab stay inside the wizard.
  await e(`${wizardButton('완료')}.focus();true`);
  for(let i=0;i<14;i++){await key('Tab',9,i>=7);assert(await e(`Boolean(document.activeElement?.closest('.setup-wizard'))`),'Focus escaped the wizard at Tab '+i);}
  checks.push('tab trap');

  // 5. Esc = skip: every value back to when the wizard opened, and it is done.
  await key('Escape',27);
  await wait(`!document.querySelector('.setup-wizard')`);
  await wait(`document.querySelector('.app-shell').dataset.theme==='ink'&&document.querySelector('.app-workspace.tabs-vertical')&&document.documentElement.style.getPropertyValue('--ui-zoom')==='1'`);
  const restored=await e(`({prefs:${prefs},scale:localStorage.getItem('tiles-explorer:uiScale'),flag:${flag},tree:Boolean(${active}.querySelector('.fe-tree-node')),density:${active}.querySelector('.fe-root')?.dataset.density})`);
  assert(restored.prefs.navigation==='tree'&&restored.prefs.density==='normal'&&restored.prefs.showHidden===false&&restored.prefs.showExtensions===true,'Explorer settings restored: '+JSON.stringify(restored));
  assert(restored.scale==='1'&&restored.flag==='done'&&restored.density==='normal','Scale restored and wizard done: '+JSON.stringify(restored));
  await wait(`${active}.querySelector('.fe-tree-node')&&localStorage.getItem('tiles-explorer:theme')==='ink'`);
  checks.push('esc restores');

  // 6. A change made in settings just before 다시 하기 is the value skip returns to.
  const openSettings=async()=>{await e(`document.querySelector('.title-settings-btn').click();true`);await wait(`document.querySelector('.settings-dialog[open]')`);await e(`document.querySelector('#settings-tab-general').click();true`);await wait(`document.querySelector('.setup-wizard-launch')`);};
  await openSettings();
  await shot('setup-wizard-settings-general');
  await e(`[...document.querySelector('#setting-explorer-navigation').nextElementSibling.querySelectorAll('button')].find(b=>b.textContent==='컴팩트').click();true`);
  await wait(`${prefs}.navigation==='compact'`);
  await e(`document.querySelector('.setup-wizard-launch').click();true`);
  await wait(`document.querySelector('.setup-wizard[open]')&&!document.querySelector('.settings-dialog')`);
  assert(await e(`document.querySelector('.setup-wizard').contains(document.activeElement)`),'Focus moves into the reopened wizard');
  await key('Escape',27);
  await wait(`!document.querySelector('.setup-wizard')`);
  assert(await e(`${prefs}.navigation==='compact'`),'Skip after 다시 하기 must keep the change made in settings before it');
  checks.push('reopen snapshot');

  // 7. 다시 하기 → choose → 완료 keeps the choice.
  await openSettings();
  await e(`document.querySelector('.setup-wizard-launch').click();true`);
  await wait(`document.querySelector('.setup-wizard[open]')`);
  assert(await e(`document.querySelector('.setup-wizard .theme-card.active')?.textContent.includes('슬레이트 다크')`),'Reopened wizard shows the current theme');
  await e(`[...document.querySelectorAll('.setup-wizard .theme-card')].find(b=>b.textContent.includes('옥빛')).click();true`);
  for(let i=0;i<3;i++)await press('다음');
  await press('완료');
  await wait(`!document.querySelector('.setup-wizard')&&document.querySelector('.app-shell').dataset.theme==='light'`);
  await wait(`localStorage.getItem('tiles-explorer:theme')==='light'&&${flag}==='done'`);
  assert(await e(`${prefs}.navigation==='compact'`),'완료 keeps the values');
  checks.push('reopen finish');

  const forbidden=await e(`workspaceQA.forbidden`);
  assert(forbidden.length===0,'Unexpected native actions: '+JSON.stringify(forbidden));
  return {passed:true,checks,placed,restored};
}
