import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import TabBar from '../src/components/TabBar';
import {defaultLayout} from '../src/state/layout';
import {setActiveTab, type AppPersist} from '../src/state/app';
import {moveTab,moveTabToRoot,moveTabGroup,assignTabGroup,createTabGroup,renameTabGroup,toggleTabGroup,dissolveTabGroup,setTabGroupColor,shiftTab} from '../src/state/tabGrouping';
import '../../library/_inkgreen/inkgreen-theme.css';
import '../src/App.css';

const qa=window as any;
qa.tabGroupQA={state:null,forbidden:[]};
qa.__TAURI_INTERNALS__={invoke:async(command:string)=>{qa.tabGroupQA.forbidden.push(command);throw Error('Native action prohibited: '+command);}};
const orientation=new URL(location.href).searchParams.get('orientation')==='vertical'?'vertical':'horizontal';
const initial:AppPersist={version:1,nextTabId:5,activeTabId:'t2',recent:[],
  groups:[{id:'g1',name:'문서 작업',collapsed:false},{id:'g2',name:'미디어 정리',collapsed:false}],
  tabs:Array.from({length:5},(_,index)=>({id:`t${index}`,name:`시험 탭 ${index+1}`,renamed:true,layout:defaultLayout(),...(index<2?{groupId:'g1'}:index>2?{groupId:'g2'}:{})})),
};
function Host(){
 const [state,setState]=useState(initial);qa.tabGroupQA.state=state;
 const forbidden=()=>{throw Error('This QA fixture only supports grouping and reordering');};
 return <div className="app-shell" data-theme="ink" style={{height:'100vh',width:'100vw'}}><div className={`app-workspace tabs-${orientation}`}>
  <TabBar orientation={orientation} tabs={state.tabs} groups={state.groups!} activeTabId={state.activeTabId} recent={[]}
   onSelect={id=>setState(previous=>setActiveTab(previous,id))} onAdd={forbidden} onClose={forbidden} onRename={forbidden}
   onRestoreRecent={forbidden} onChangeSplit={forbidden}
   onMove={(id,target,after)=>setState(previous=>moveTab(previous,id,target,after))}
   onMoveRoot={(id,target,after)=>setState(previous=>moveTabToRoot(previous,id,target,after))}
   onMoveGroup={(id,target,after)=>setState(previous=>moveTabGroup(previous,id,target,after))}
   onAssignGroup={(id,group)=>setState(previous=>assignTabGroup(previous,id,group))}
   onCreateGroup={(id,name)=>setState(previous=>createTabGroup(previous,id,name))}
   onRenameGroup={(id,name)=>setState(previous=>renameTabGroup(previous,id,name))}
   onToggleGroup={id=>setState(previous=>toggleTabGroup(previous,id))}
   onDissolveGroup={id=>setState(previous=>dissolveTabGroup(previous,id))}
   onSetGroupColor={(id,color)=>setState(previous=>setTabGroupColor(previous,id,color))}
   onShiftTab={(id,delta)=>setState(previous=>shiftTab(previous,id,delta))}/>
  <main style={{flex:1,padding:24,color:'var(--w-text1)'}}>격리된 탭 정렬 시험 · 파일과 프로그램을 열지 않습니다.</main>
 </div></div>;
}
createRoot(document.getElementById('root')!).render(<Host/>);
