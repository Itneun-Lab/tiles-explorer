const test=require('node:test'),assert=require('node:assert/strict');
const {fixture,find,loadPure}=require('./helpers/hookFixture.cjs');
const {popupStub}=require('./helpers/popupStub.cjs');
function setup(orientation='horizontal',groups=[],win={addEventListener(){},removeEventListener(){},setTimeout(){return 0;},clearTimeout(){}}){
 const calls=[];
 const tabs=Array.from({length:3},(_,i)=>({id:`t${i}`,name:`Tab ${i}`,renamed:true,layout:{panes:[]},...(i<2&&groups.length?{groupId:groups[0].id}:{})}));
 const f=fixture('../../src/components/TabBar.tsx',{
  '../state/tabLabel':loadPure('../../src/state/tabLabel.ts'),
  '../types':{SPLIT_KINDS:['1x2','2x2']},'../state/uiprefs':{fixedCoord:value=>value},
  '../state/tabGroupColors':loadPure('../../src/state/tabGroupColors.ts'),
  '../state/tabOrder':loadPure('../../src/state/tabOrder.ts'),
  './popupCore':{restoreFocusToActivePane(){},clickOrigin:event=>event?.detail===0?'keyboard':'mouse',focusOptions:()=>({preventScroll:true})},'./usePopup':popupStub(),
 },{document:{addEventListener(){},removeEventListener(){}},window:win,requestAnimationFrame(){}});
 const callback=name=>(...args)=>calls.push([name,...args]);
 const props={orientation,tabs,groups,activeTabId:'t2',recent:[],onSelect:callback('select'),onAdd:callback('add'),onClose:callback('close'),onRename:callback('rename'),onRestoreRecent(){},onChangeSplit(){},
  onMove:callback('move'),onMoveRoot:callback('root'),onMoveGroup:callback('move-group'),onAssignGroup:callback('assign'),onRenameGroup:callback('rename-group'),onToggleGroup:callback('toggle'),onDissolveGroup:callback('dissolve'),onSetGroupColor:callback('color')};
 const tab=(tree,id)=>find(tree,n=>n.props?.tab?.id===id);
 return {f,props,calls,tab};
}
for(const orientation of ['horizontal','vertical'])test(`${orientation} tab drag reorders before/after its target and ignores external drags`,async()=>{
 const s=setup(orientation);let tree=s.f.render(s.props);const dataTransfer={setData(type,id){assert.equal(type,'application/x-tiles-tab');assert.equal(id,'tab:t0');}};
 const event={dataTransfer,clientX:75,clientY:75,currentTarget:{getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})},preventDefault(){},stopPropagation(){}};
 s.tab(tree,'t2').props.drag.onDrop(event);assert.equal(s.calls.length,0);
 s.tab(tree,'t0').props.drag.onDragStart(event);s.tab(tree,'t2').props.drag.onDragOver(event);tree=await s.f.settle();
 // "After the last root tab" is the end slot: one bar on the end boundary, none on the tab itself.
 assert.equal(s.tab(tree,'t2').props.drag['data-drop'],undefined);
 assert.equal(find(tree,n=>n.props?.['data-root-before']==='end').props['data-drop'],'before');
 s.tab(tree,'t2').props.drag.onDrop(event);assert.deepEqual(s.calls,[['move','t0','t2',true]]);
 s.tab(tree,'t0').props.drag.onDragStart(event);s.tab(tree,'t1').props.drag.onDrop({...event,clientX:10,clientY:10});
 assert.deepEqual(s.calls.at(-1),['move','t0','t1',false]);s.f.unmount();
});
test('collapsed groups hide only tab controls and keyboard navigation skips hidden members',()=>{
 const s=setup('vertical',[{id:'g1',name:'작업',collapsed:true}]);const tree=s.f.render(s.props);
 assert.equal(s.tab(tree,'t0'),null);assert.equal(s.tab(tree,'t1'),null);assert.ok(s.tab(tree,'t2'));
 const toggle=find(tree,n=>n.props?.className==='tab-group-toggle');assert.equal(toggle.props['aria-expanded'],false);
 toggle.props.onClick();assert.deepEqual(s.calls,[['toggle','g1']]);
 find(tree,n=>n.props?.role==='tablist').props.onKeyDown({target:{matches:()=>true},key:'Home',preventDefault(){}});
 assert.deepEqual(s.calls.at(-1),['select','t2']);assert.ok(!s.calls.some(call=>call[0]==='close'));s.f.unmount();
});
test('dropping on a collapsed group assigns membership and dropping outside removes membership',()=>{
 const s=setup('horizontal',[{id:'g1',name:'작업',collapsed:true}]);const tree=s.f.render(s.props);
 const event={dataTransfer:{setData(){}},preventDefault(){},stopPropagation(){}};
 s.tab(tree,'t2').props.drag.onDragStart(event);
 find(tree,n=>n.props?.className==='tab-group-header').props.onDrop(event);
 assert.deepEqual(s.calls,[['assign','t2','g1']]);
 s.tab(tree,'t2').props.drag.onDragStart(event);assert.equal(find(tree,n=>n.props?.className==='tab-ungroup-drop'),null);find(tree,n=>n.props?.['data-root-before']==='end').props.onDrop(event);
 assert.deepEqual(s.calls.at(-1),['root','t2',undefined,false]);s.f.unmount();
});
test('collapsed rail: 새 탭 chosen outside the overlay keeps the list open for the new name, then closes after it',async()=>{
 // Timers run only when flushed, so a close scheduled in the gap between the menu closing and the rename
 // starting would fire here (it used to hide the list and blur the fresh name field → default name kept).
 let timers=new Map(),next=1;
 const win={addEventListener(){},removeEventListener(){},setTimeout(fn){timers.set(next,fn);return next++;},clearTimeout(id){timers.delete(id);}};
 const flush=async()=>{await s.f.settle();for(let i=0;i<5&&timers.size;i++){const run=[...timers.values()];timers=new Map();run.forEach(fn=>fn());await s.f.settle();}return s.f.settle();};
 const s=setup('vertical',[],win);s.props.collapsed=true;let tree=s.f.render(s.props);tree=await s.f.settle();
 const dock=()=>find(tree,n=>n.props?.className==='tab-rail-dock');
 const item=label=>find(tree,n=>n.type==='button'&&[].concat(n.props.children).filter(c=>typeof c==='string').join('').trim()===label);
 dock().props.onMouseEnter();dock().props.onMouseMove({clientX:4,currentTarget:{getBoundingClientRect:()=>({right:16})}});tree=await flush();
 assert.equal(dock().props['data-peek'],true);
 find(tree,n=>n.props?.className==='workspace-add').props.onClick({preventDefault(){},stopPropagation(){},currentTarget:{getBoundingClientRect:()=>({left:180,bottom:70})}});tree=await s.f.settle();
 dock().props.onMouseLeave();                       // pointer moves onto the part of the menu outside the list
 item('새 탭').props.onClick();tree=await s.f.settle();assert.deepEqual(s.calls.at(-1),['add']);
 dock().props.onMouseLeave();                       // boundary event after the menu disappears under the pointer
 s.props={...s.props,tabs:[...s.props.tabs,{id:'t3',name:'탭 4',renamed:false,layout:{panes:[]}}],activeTabId:'t3'};
 tree=s.f.render(s.props);tree=await flush();
 assert.equal(dock().props['data-peek'],true,'list stays open while the new tab is being named');
 assert.equal(s.tab(tree,'t3').props.editing,true);
 s.tab(tree,'t3').props.onCommitRename('작업용');tree=await flush();
 assert.deepEqual(s.calls.at(-1),['rename','t3','작업용']);
 assert.equal(dock().props['data-peek'],undefined,'naming done with the pointer outside: the list closes');
 s.f.unmount();
});

test('tab menu no longer creates groups; + and empty-space right-click offer 새 탭 / 새 그룹 and open the name for editing',async()=>{
 const s=setup('vertical',[{id:'g1',name:'작업',collapsed:false}]);s.props.onAddGroup=()=>s.calls.push(['add-group']);let tree=s.f.render(s.props);
 const item=label=>find(tree,n=>n.type==='button'&&[].concat(n.props.children).filter(c=>typeof c==='string').join('').trim()===label);
 // Tab right-click: no group creation and no group destinations.
 s.tab(tree,'t2').props.onContextMenu({preventDefault(){},stopPropagation(){},clientX:0,clientY:0});tree=await s.f.settle();
 assert.equal(find(tree,n=>n.props?.['aria-label']==='새 그룹 이름'),null);assert.equal(item('작업에 넣기'),null);
 // + opens the chooser; 새 그룹 adds a group and its name field opens with focus.
 const plus=find(tree,n=>n.props?.className==='workspace-add');assert.equal(plus.props['aria-haspopup'],'menu');
 plus.props.onClick({preventDefault(){},stopPropagation(){},currentTarget:{getBoundingClientRect:()=>({left:0,bottom:20})}});tree=await s.f.settle();
 assert.equal(find(tree,n=>n.props?.role==='menu').props['aria-label'],'새로 만들기');
 item('새 그룹').props.onClick();assert.deepEqual(s.calls.at(-1),['add-group']);
 s.props={...s.props,tabs:[...s.props.tabs,{id:'t3',name:'탭 4',renamed:false,layout:{panes:[]},groupId:'g2'}],groups:[...s.props.groups,{id:'g2',name:'새 그룹',collapsed:false}],activeTabId:'t3'};
 tree=s.f.render(s.props);tree=await s.f.settle();
 assert.equal(find(tree,n=>n.props?.className==='tab-group-name-input')?.props.value,'새 그룹');
 // Right-click on empty rail space: 새 탭 adds a tab and starts renaming it.
 const bar=find(tree,n=>typeof n.props?.className==='string'&&n.props.className.startsWith('tab-bar '));
 bar.props.onContextMenu({target:{closest:()=>null},preventDefault(){},stopPropagation(){},clientX:30,clientY:300});tree=await s.f.settle();
 item('새 탭').props.onClick();assert.deepEqual(s.calls.at(-1),['add']);
 s.props={...s.props,tabs:[...s.props.tabs,{id:'t4',name:'탭 5',renamed:false,layout:{panes:[]}}],activeTabId:'t4'};
 tree=s.f.render(s.props);tree=await s.f.settle();
 assert.equal(s.tab(tree,'t4').props.editing,true);
 find(tree,n=>n.props?.['aria-label']==='작업 그룹 해제').props.onClick();assert.deepEqual(s.calls.at(-1),['dissolve','g1']);s.f.unmount();
});

for(const orientation of ['horizontal','vertical'])test(`${orientation} group headers drag the entire group and root gaps support explicit ungrouping`,async()=>{
 const s=setup(orientation,[{id:'g1',name:'작업',collapsed:false}]);let tree=s.f.render(s.props);
 const event={dataTransfer:{setData(){}},clientX:75,clientY:75,currentTarget:{getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})},preventDefault(){},stopPropagation(){}};
 const header=find(tree,n=>n.props?.className==='tab-group-header');assert.equal(header.props.draggable,true);
 header.props.onDragStart(event);s.tab(tree,'t2').props.drag.onDrop(event);
 assert.deepEqual(s.calls.at(-1),['move-group','g1','t2',true]);
 s.tab(tree,'t1').props.drag.onDragStart(event);
 const gap=find(tree,n=>n.props?.['data-root-before']==='t2');gap.props.onDragOver(event);tree=await s.f.settle();
 assert.equal(find(tree,n=>n.props?.['data-root-before']==='t2').props['data-drop'],'before');
 find(tree,n=>n.props?.['data-root-before']==='t2').props.onDrop(event);
 assert.deepEqual(s.calls.at(-1),['root','t1','t2',false]);
 assert.ok(find(tree,n=>n.props?.className==='tab-group-folder'));
 assert.ok(find(tree,n=>n.props?.className==='tab-group-children'));s.f.unmount();
});

for(const orientation of ['horizontal','vertical'])test(`${orientation} group color: header shows the color, swatches change it and legacy groups render neutrally`,async()=>{
 const s=setup(orientation,[{id:'g1',name:'작업',collapsed:true,color:'blue'}]);let tree=s.f.render(s.props);
 assert.equal(find(tree,n=>n.props?.className==='tab-group').props['data-color'],'blue');
 const button=tree=>find(tree,n=>n.props?.['aria-label']==='작업 그룹 색상 변경');
 assert.equal(find(tree,n=>n.props?.className==='tab-group-colors'),null);
 button(tree).props.onClick();tree=await s.f.settle();
 assert.equal(button(tree).props['aria-expanded'],true);
 const swatch=label=>find(tree,n=>n.props?.className==='tab-group-swatch'&&n.props['aria-label']===label);
 assert.equal(swatch('파랑').props['aria-pressed'],true);assert.equal(swatch('파랑').props.autoFocus,true);
 assert.equal(swatch('빨강').props['aria-pressed'],false);
 swatch('빨강').props.onClick({currentTarget:{parentElement:null}});tree=await s.f.settle();
 assert.deepEqual(s.calls,[['color','g1','red']]);
 assert.equal(find(tree,n=>n.props?.className==='tab-group-colors'),null);
 assert.equal(find(tree,n=>n.props?.className==='tab-group-header').props.draggable,true);
 s.f.unmount();
 const legacy=setup(orientation,[{id:'g1',name:'작업',collapsed:true}]);tree=legacy.f.render(legacy.props);
 assert.equal(find(tree,n=>n.props?.className==='tab-group').props['data-color'],undefined);
 legacy.f.unmount();
});

test('renaming from a collapsed workspace rail edits in the overlay without pinning it or changing membership',async()=>{
 const s=setup('vertical',[{id:'g1',name:'작업',collapsed:false}]);s.props.collapsed=true;s.props.onToggleCollapsed=()=>s.calls.push(['expand']);
 let tree=s.f.render(s.props);s.tab(tree,'t2').props.onContextMenu({preventDefault(){},stopPropagation(){},clientX:10,clientY:10});tree=await s.f.settle();
 find(tree,n=>n.type==='button'&&n.props.children==='이름 변경').props.onClick();tree=await s.f.settle();
 assert.deepEqual(s.calls,[]);assert.equal(s.tab(tree,'t2').props.editing,true);assert.equal(s.tab(tree,'t0').props.tab.groupId,'g1');s.f.unmount();
});

test('vertical rail "+" inserts a dragged tab or group at the top, not the end',async()=>{
 const s=setup('vertical',[{id:'g1',name:'작업',collapsed:false}]);let tree=s.f.render(s.props);
 const event={dataTransfer:{setData(){},dropEffect:''},clientX:10,clientY:10,currentTarget:{getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})},preventDefault(){},stopPropagation(){}};
 const add=tree=>find(tree,n=>n.props?.className==='workspace-add');
 s.tab(tree,'t2').props.drag.onDragStart(event);add(tree).props.onDragOver(event);tree=await s.f.settle();
 // The marker shows the real destination: the boundary before the first root item.
 assert.equal(find(tree,n=>n.props?.['data-root-before']==='t0').props['data-drop'],'before');
 add(tree).props.onDrop(event);assert.deepEqual(s.calls.at(-1),['root','t2','t0',false]);
 // The group that is already first: dropping on "+" is a no-op and clears the marker.
 const header=find(tree,n=>n.props?.className==='tab-group-header');header.props.onDragStart(event);
 add(tree).props.onDragOver(event);tree=await s.f.settle();
 assert.equal(find(tree,n=>n.props?.['data-drop']),null);
 const before=s.calls.length;add(tree).props.onDrop(event);assert.equal(s.calls.length,before);s.f.unmount();
});

test('hovering the dragged group header itself clears a stale marker',async()=>{
 const s=setup('vertical',[{id:'g1',name:'작업',collapsed:false}]);let tree=s.f.render(s.props);
 let prevented=0;const event={dataTransfer:{setData(){},dropEffect:''},clientX:10,clientY:75,currentTarget:{getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})},preventDefault(){prevented++;},stopPropagation(){}};
 const header=tree=>find(tree,n=>n.props?.className==='tab-group-header');
 header(tree).props.onDragStart(event);
 s.tab(tree,'t2').props.drag.onDragOver(event);tree=await s.f.settle();
 assert.ok(find(tree,n=>n.props?.['data-drop']),'marker after hovering another tab');
 prevented=0;header(tree).props.onDragOver(event);tree=await s.f.settle();
 assert.equal(prevented,0,'own header is not a drop target');
 assert.equal(find(tree,n=>n.props?.['data-drop']||n.props?.['data-drop-inside']),null);
 // The group container itself behaves the same.
 s.tab(tree,'t2').props.drag.onDragOver(event);tree=await s.f.settle();
 const group=find(tree,n=>n.props?.role==='presentation'&&String(n.props.className).startsWith('tab-group'));
 group.props.onDragOver({...event,target:'self',currentTarget:'self'});tree=await s.f.settle();
 assert.equal(find(tree,n=>n.props?.['data-drop']),null);s.f.unmount();
});

test('repeated dragover over the same slot keeps the same marker state (no re-render churn)',async()=>{
 const s=setup('horizontal');let tree=s.f.render(s.props);
 const event={dataTransfer:{setData(){},dropEffect:''},clientX:75,clientY:75,currentTarget:{getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})},preventDefault(){},stopPropagation(){}};
 s.tab(tree,'t0').props.drag.onDragStart(event);s.tab(tree,'t1').props.drag.onDragOver(event);tree=await s.f.settle();
 const marked=find(tree,n=>n.props?.['data-drop']);
 for(let i=0;i<5;i++)s.tab(tree,'t1').props.drag.onDragOver(event);
 // settle() re-renders only when a state setter produced a new value; the tree must be the same object.
 assert.equal(await s.f.settle(),tree);assert.ok(marked);s.f.unmount();
});

test('tab rename: blur with a duplicate name reverts, leaves edit mode and re-enables dragging',async()=>{
 const s=setup('horizontal');let tree=s.f.render(s.props);
 s.tab(tree,'t2').props.onStartRename();tree=await s.f.settle();
 assert.equal(s.tab(tree,'t2').props.editing,true);assert.equal(s.tab(tree,'t0').props.drag.draggable,false);
 s.tab(tree,'t2').props.onRejectRename();tree=await s.f.settle();
 assert.equal(s.tab(tree,'t2').props.editing,false);assert.equal(s.tab(tree,'t0').props.drag.draggable,true);
 assert.match(find(tree,n=>n.props?.className==='tab-bar-notice').props.children,/이미 사용 중인 탭 이름/);
 assert.ok(!s.calls.some(call=>call[0]==='rename'));
 // TabItem itself: blur on a duplicate rejects; Escape settles so the unmount blur can't decide again.
 const item=s.tab(tree,'t2');const events=[];
 s.f.useComponent(item.type);
 const props={...item.props,editing:true,onRejectRename:()=>events.push('reject'),onCommitRename:name=>events.push('commit:'+name),onCancelRename:()=>events.push('cancel')};
 let view=s.f.render(props);view=await s.f.settle();
 const input=view=>find(view,n=>n.type==='input');
 input(view).props.onChange({target:{value:'Tab 0'}});view=await s.f.settle();
 assert.equal(input(view).props['aria-invalid'],true);
 input(view).props.onBlur();assert.deepEqual(events,['reject']);
 s.f.render({...props,editing:false});view=s.f.render(props);view=await s.f.settle();
 input(view).props.onKeyDown({key:'Escape',nativeEvent:{},preventDefault(){},stopPropagation(){}});input(view).props.onBlur();
 assert.deepEqual(events,['reject','cancel']);
 s.f.unmount();
});

test('group rename commits on blur, keeps editing with a message on duplicate Enter and reverts a duplicate on blur',async()=>{
 const s=setup('horizontal',[{id:'g1',name:'작업',collapsed:false},{id:'g2',name:'기타',collapsed:false}]);
 s.props.tabs[2].groupId='g2';let tree=s.f.render(s.props);
 const rename=tree=>find(tree,n=>n.props?.['aria-label']==='작업 그룹 이름 변경');
 const input=tree=>find(tree,n=>n.props?.className==='tab-group-name-input');
 const key=k=>({key:k,nativeEvent:{isComposing:false},preventDefault(){},stopPropagation(){}});
 rename(tree).props.onClick();tree=await s.f.settle();
 input(tree).props.onChange({target:{value:'새 이름'}});tree=await s.f.settle();
 input(tree).props.onBlur();tree=await s.f.settle();
 assert.deepEqual(s.calls.at(-1),['rename-group','g1','새 이름']);assert.equal(input(tree),null);
 // Duplicate + Enter: stays in edit mode with a visible message, nothing renamed.
 rename(tree).props.onClick();tree=await s.f.settle();
 input(tree).props.onChange({target:{value:'기타'}});tree=await s.f.settle();
 const count=s.calls.length;input(tree).props.onKeyDown(key('Enter'));tree=await s.f.settle();
 assert.ok(input(tree));assert.equal(s.calls.length,count);
 assert.match(find(tree,n=>n.props?.id==='tab-group-name-error-g1').props.children,/이미 사용 중인 그룹 이름/);
 // Empty + Enter: also kept with a message.
 input(tree).props.onChange({target:{value:'  '}});tree=await s.f.settle();input(tree).props.onKeyDown(key('Enter'));tree=await s.f.settle();
 assert.match(find(tree,n=>n.props?.id==='tab-group-name-error-g1').props.children,/그룹 이름을 입력/);
 // Duplicate + blur: reverts with a notice.
 input(tree).props.onChange({target:{value:'기타'}});tree=await s.f.settle();input(tree).props.onBlur();tree=await s.f.settle();
 assert.equal(input(tree),null);assert.equal(s.calls.length,count);
 assert.match(find(tree,n=>n.props?.className==='tab-bar-notice').props.children,/그룹 이름이라 이름 변경을 취소/);
 // Escape cancels; the trailing blur does not commit.
 rename(tree).props.onClick();tree=await s.f.settle();
 input(tree).props.onChange({target:{value:'버림'}});tree=await s.f.settle();
 const stale=input(tree);stale.props.onKeyDown(key('Escape'));stale.props.onBlur();tree=await s.f.settle();
 assert.equal(s.calls.length,count);s.f.unmount();
});

test('tab menu has no move or group items, inside or outside a group; Ctrl+Shift+PageUp/PageDown reorder from the keyboard',async()=>{
 const s=setup('vertical',[{id:'g1',name:'작업',collapsed:false}]);s.props.onShiftTab=(id,delta)=>s.calls.push(['shift',id,delta]);
 let tree=s.f.render(s.props);
 const item=label=>find(tree,n=>n.type==='button'&&[].concat(n.props.children).join('')===label);
 s.tab(tree,'t0').props.onContextMenu({preventDefault(){},stopPropagation(){},clientX:5,clientY:5});tree=await s.f.settle();
 for(const label of ['위로 이동','아래로 이동','왼쪽으로 이동','오른쪽으로 이동'])assert.equal(item(label),null);
 assert.ok(item('이름 변경'));assert.ok(item('탭 닫기'));
 s.tab(tree,'t1').props.onContextMenu({preventDefault(){},stopPropagation(){},clientX:5,clientY:5});tree=await s.f.settle();
 // A tab inside a group: no group section at all (it moves between groups by dragging).
 assert.equal(item('작업에 넣기'),null);assert.equal(item('작업 그룹에서 빼기'),null);
 assert.equal(find(tree,n=>n.props?.className==='tab-ctx-label'&&n.props.children==='탭 그룹'),null);
 // A tab outside any group: the same, no group destinations.
 s.tab(tree,'t2').props.onContextMenu({preventDefault(){},stopPropagation(){},clientX:5,clientY:5});tree=await s.f.settle();
 assert.equal(item('작업에 넣기'),null);assert.equal(find(tree,n=>n.props?.className==='tab-ctx-label'&&n.props.children==='탭 그룹'),null);
 assert.ok(find(tree,n=>n.props?.className==='tab-ctx-label'&&n.props.children==='분할 변경'));assert.ok(!s.calls.some(call=>call[0]==='assign'||call[0]==='root'));
 const prevented=[];const keyEvent=key=>({key,ctrlKey:true,shiftKey:true,target:{matches:()=>true,dataset:{tabId:'t2'}},preventDefault(){prevented.push(key);}});
 const strip=find(tree,n=>n.props?.role==='tablist');
 strip.props.onKeyDown(keyEvent('PageUp'));strip.props.onKeyDown(keyEvent('PageDown'));
 assert.deepEqual(s.calls.slice(-2),[['shift','t2',-1],['shift','t2',1]]);assert.deepEqual(prevented,['PageUp','PageDown']);
 s.f.unmount();
});

test('group menu: 새 탭 adds a tab to that group and opens its name; without groups the tab menu has no group section',async()=>{
 const s=setup('vertical',[{id:'g1',name:'작업',collapsed:false}]);s.props.onAddToGroup=id=>s.calls.push(['add-to-group',id]);let tree=s.f.render(s.props);
 const item=label=>find(tree,n=>n.type==='button'&&[].concat(n.props.children).filter(c=>typeof c==='string').join('').trim()===label);
 find(tree,n=>n.props?.className==='tab-group-header').props.onContextMenu({preventDefault(){},stopPropagation(){},clientX:5,clientY:5});tree=await s.f.settle();
 assert.equal(find(tree,n=>n.props?.role==='menu').props['aria-label'],'작업 그룹 메뉴');assert.equal(item('새 그룹'),null);
 item('새 탭').props.onClick();tree=await s.f.settle();
 assert.deepEqual(s.calls,[['add-to-group','g1']]);assert.equal(find(tree,n=>n.props?.role==='menu'),null);
 s.props={...s.props,tabs:[s.props.tabs[0],s.props.tabs[1],{id:'t3',name:'탭 4',renamed:false,layout:{panes:[]},groupId:'g1'},s.props.tabs[2]],activeTabId:'t3'};
 tree=s.f.render(s.props);tree=await s.f.settle();
 assert.equal(s.tab(tree,'t3').props.editing,true);s.f.unmount();
 const plain=setup('vertical');tree=plain.f.render(plain.props);
 plain.tab(tree,'t0').props.onContextMenu({preventDefault(){},stopPropagation(){},clientX:5,clientY:5});tree=await plain.f.settle();
 assert.equal(find(tree,n=>n.props?.className==='tab-ctx-label'&&n.props.children==='탭 그룹'),null);
 assert.ok(find(tree,n=>n.props?.className==='tab-ctx-label'&&n.props.children==='분할 변경'));plain.f.unmount();
});

test('group context menu keeps collapsed-rail group actions reachable; current split is marked',async()=>{
 const s=setup('vertical',[{id:'g1',name:'작업',collapsed:false,color:'blue'}]);s.props.collapsed=true;s.props.onToggleCollapsed=()=>s.calls.push(['expand']);
 s.props.tabs.forEach(tab=>tab.layout={split:'1x2',panes:[]});
 let tree=s.f.render(s.props);
 const item=label=>find(tree,n=>n.type==='button'&&[].concat(n.props.children).join('').trim()===label);
 const header=()=>find(tree,n=>n.props?.className==='tab-group-header');
 const openGroupMenu=async()=>{header().props.onContextMenu({preventDefault(){},stopPropagation(){},clientX:5,clientY:5});tree=await s.f.settle();};
 await openGroupMenu();item('그룹 접기').props.onClick();assert.deepEqual(s.calls.at(-1),['toggle','g1']);
 await openGroupMenu();
 find(tree,n=>n.props?.className==='tab-ctx-swatch tab-group-swatch'&&n.props['aria-label']==='빨강').props.onClick();assert.deepEqual(s.calls.at(-1),['color','g1','red']);
 await openGroupMenu();item('그룹 이름 변경').props.onClick();tree=await s.f.settle();
 assert.ok(!s.calls.some(call=>call[0]==='expand'));assert.ok(find(tree,n=>n.props?.className==='tab-group-name-input'));
 find(tree,n=>n.props?.className==='tab-group-name-input').props.onKeyDown({key:'Escape',nativeEvent:{},preventDefault(){},stopPropagation(){}});tree=await s.f.settle();
 await openGroupMenu();item('그룹 해제 (탭 유지)').props.onClick();assert.deepEqual(s.calls.at(-1),['dissolve','g1']);
 s.tab(tree,'t2').props.onContextMenu({preventDefault(){},stopPropagation(){},clientX:5,clientY:5});tree=await s.f.settle();
 const split=k=>find(tree,n=>n.props?.className==='tab-ctx-split'&&n.props.children===k);
 assert.equal(split('1x2').props.disabled,true);assert.equal(split('1x2').props['aria-pressed'],true);assert.equal(split('2x2').props.disabled,false);
 s.f.unmount();
});
