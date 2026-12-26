const test=require('node:test'),assert=require('node:assert/strict');
const {loadPure}=require('./helpers/hookFixture.cjs');
const wizard=loadPure('../../src/state/setupWizard.ts');
function storage(values={}){const data={...values},writes=[];return {data,writes,getItem:key=>key in data?data[key]:null,setItem(key,value){data[key]=String(value);writes.push([key,String(value)]);}};}

test('auto-open: only a first run (no saved workspace) or an unfinished wizard',()=>{
 const fresh=storage();
 assert.equal(wizard.shouldAutoOpen(fresh),true);
 assert.deepEqual(fresh.writes,[['tiles-explorer:setupWizard','pending']]);
 assert.equal(wizard.shouldAutoOpen(fresh),true,'closing the app mid-wizard shows it again');
 const existing=storage({'tiles-explorer:app:v1':'{}'});
 assert.equal(wizard.shouldAutoOpen(existing),false);
 assert.deepEqual(existing.writes,[],'users of earlier versions get nothing written');
 assert.equal(wizard.shouldAutoOpen(storage({'tiles-explorer:setupWizard':'pending','tiles-explorer:app:v1':'{}'})),true);
 assert.equal(wizard.shouldAutoOpen(storage({'tiles-explorer:setupWizard':'done'})),false);
 const broken={getItem(){throw Error('denied');},setItem(){throw Error('denied');}};
 assert.equal(wizard.shouldAutoOpen(broken),false,'storage errors never block the app');
});

test('finishing or skipping marks the wizard done',()=>{
 const s=storage({'tiles-explorer:setupWizard':'pending'});
 wizard.markSetupDone(s);
 assert.equal(s.data['tiles-explorer:setupWizard'],'done');
 assert.equal(wizard.shouldAutoOpen(s),false);
});

test('skip puts back every value the wizard changes',()=>{
 const calls=[];
 const values={theme:'ink',tabOrientation:'vertical',uiScale:1,navigation:'tree',density:'normal',showHidden:false,showExtensions:true};
 wizard.restoreSetup(values,{setTheme:v=>calls.push(['theme',v]),setTabOrientation:v=>calls.push(['tabs',v]),setUiScale:v=>calls.push(['scale',v]),updateExplorer:v=>calls.push(['explorer',{...v}])});
 assert.deepEqual(calls,[['theme','ink'],['tabs','vertical'],['scale',1],['explorer',{navigation:'tree',density:'normal',showHidden:false,showExtensions:true}]]);
});

test('four steps in the designed order',()=>{
 assert.deepEqual([...wizard.SETUP_STEPS.map(step=>step.id)],['theme','layout','display','files']);
});

const {fixture,find}=require('./helpers/hookFixture.cjs');
const {popupStub}=require('./helpers/popupStub.cjs');
function screen(overrides={}){
 const popups=[],calls=[],prefs={navigation:'tree',density:'normal',showHidden:false,showExtensions:true};
 const f=fixture('../../src/components/SetupWizard.tsx',{
  'react-dom':{createPortal:node=>node},
  'file-explorer-lib':{useExplorerPreferences:()=>prefs,updateExplorerPreferences:update=>calls.push(['explorer',{...update}])},
  '../state/theme':loadPure('../../src/state/theme.ts'),
  '../state/uiprefs':loadPure('../../src/state/uiprefs.ts'),
  '../state/setupWizard':wizard,
  './usePopup':popupStub(popups),
 },{document:{body:{}}});
 const props={theme:'ink',tabOrientation:'vertical',uiScale:1,hasExplorer:true,
  onThemeChange:v=>calls.push(['theme',v]),onTabOrientationChange:v=>calls.push(['tabs',v]),onScaleChange:v=>calls.push(['scale',v]),
  onFinish:()=>calls.push(['finish']),onSkip:()=>calls.push(['skip']),...overrides};
 return {f,props,calls,popups,render:()=>f.render(props)};
}
const text=node=>{if(node==null||node===false||node===true)return '';if(typeof node==='string'||typeof node==='number')return String(node);if(Array.isArray(node))return node.map(text).join('');return text(node.props?.children);};
const buttons=tree=>{const out=[];(function walk(n){if(!n||typeof n!=='object')return;if(Array.isArray(n))return n.forEach(walk);if(n.type==='button')out.push(n);[].concat(n.props?.children??[]).forEach(walk);})(tree);return out;};
const button=(tree,label)=>buttons(tree).find(b=>text(b).startsWith(label));
const title=tree=>text(find(tree,n=>n.props?.id==='setup-wizard-title'));

test('wizard walks four steps: 이전 is off on the first, the last says 완료 and keeps the choices',()=>{
 const s=screen();let tree=s.render();
 assert.equal(title(tree),'화면 테마');assert.equal(button(tree,'이전').props.disabled,true);
 assert.ok(text(tree).includes('1/4'));
 button(tree,'다음').props.onClick();tree=s.render();assert.equal(title(tree),'배치');
 button(tree,'이전').props.onClick();tree=s.render();assert.equal(title(tree),'화면 테마');
 for(const expected of ['배치','화면 밀도·UI 크기','파일 표시']){button(tree,'다음').props.onClick();tree=s.render();assert.equal(title(tree),expected);}
 assert.ok(text(tree).includes('4/4'));
 assert.equal(button(tree,'다음'),undefined);
 assert.ok(text(tree).includes('설정 창(톱니)에서 언제든 바꿀 수 있어요'));
 button(tree,'완료').props.onClick();assert.deepEqual(s.calls,[['finish']]);
 s.f.unmount();
});

test('건너뛰기, ✕, Esc (shared popup) and the dialog cancel all skip; Tab stays inside',()=>{
 const s=screen();const tree=s.render();
 button(tree,'건너뛰기').props.onClick();
 buttons(tree).find(b=>b.props['aria-label']==='닫기').props.onClick();
 const popup=s.popups.at(-1);assert.equal(popup.modal,true);popup.onClose();
 let prevented=false;find(tree,n=>n.type==='dialog').props.onCancel({preventDefault(){prevented=true;}});
 assert.equal(prevented,true);assert.deepEqual(s.calls,[['skip'],['skip'],['skip'],['skip']]);
 s.f.unmount();
});

test('each step changes the real setting at once',()=>{
 const s=screen({hasExplorer:false});let tree=s.render();
 const cards=buttons(tree).filter(b=>b.props.className?.startsWith('theme-card'));
 assert.equal(cards.length,8);cards.find(b=>text(b).includes('옥빛')).props.onClick();
 button(tree,'다음').props.onClick();tree=s.render();
 button(tree,'컴팩트').props.onClick();button(tree,'가로').props.onClick();
 assert.ok(text(tree).includes('폴더 탐색기 칸에서 차이가 보여요'));
 button(tree,'다음').props.onClick();tree=s.render();
 button(tree,'간결').props.onClick();
 const scales=buttons(tree).filter(b=>b.props.className?.startsWith('scale-btn')).map(b=>b.props['data-scale']);
 assert.deepEqual(scales,[0.85,0.9,1,1.1,1.25],'only 85–125%');
 buttons(tree).find(b=>b.props['data-scale']===1.25).props.onClick();
 button(tree,'다음').props.onClick();tree=s.render();
 button(tree,'숨김 파일 표시').props.onClick();button(tree,'파일 확장자 표시').props.onClick();
 assert.deepEqual(s.calls,[['theme','light'],['explorer',{navigation:'compact'}],['tabs','horizontal'],['explorer',{density:'compact'}],['scale',1.25],['explorer',{showHidden:true}],['explorer',{showExtensions:false}]]);
 s.f.unmount();
});

test('the explorer hint shows only when no folder explorer is on screen',()=>{
 const s=screen({hasExplorer:true});let tree=s.render();
 button(tree,'다음').props.onClick();tree=s.render();
 assert.ok(!text(tree).includes('폴더 탐색기 칸에서 차이가 보여요'));
 s.f.unmount();
});
