import {StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import Grid from '../src/components/Grid';
import type {LayoutState} from '../src/types';
import type {Theme} from '../src/state/theme';
import {updateExplorerPreferences,restoreDefaultFavorites} from 'file-explorer-lib';
import 'file-explorer-lib/styles.css';
import '../src/App.css';

// Real Grid + FolderPane + FileExplorer. No native bridge or OS input exists.
const qa=window as any;
const base='Q:\\QA';
const entry=(name:string,isDir=true,parent=base)=>({name,path:parent+'\\'+name,isDir,size:isDir?0:64,modified:1792627200,extension:isDir?null:'txt',isHidden:false});
const list=[...Array.from({length:30},(_,i)=>entry(`folder${String(i+1).padStart(2,'0')}`)),entry('sample.txt',false),entry('long-file-name-for-toolbar-and-selection-check.txt',false)];
// ?entries=N adds N files to the folder (benchmarks with a large folder).
list.push(...Array.from({length:Number(new URL(location.href).searchParams.get('entries')||0)},(_,i)=>entry(`file${String(i).padStart(5,'0')}.txt`,false)));
// ?devfiles=1 adds files whose icon comes from the name, with the extension the Rust lister reports
// (after the last dot; none for a leading-dot name).
const DEV_FILES=['App.sln','App.csproj','Program.cs','.gitignore','Dockerfile','package-lock.json','index.d.ts','README.md','보고서.hwp','web.config'];
if(new URL(location.href).searchParams.get('devfiles'))list.push(...DEV_FILES.map(name=>{const dot=name.lastIndexOf('.');return {...entry(name,false),extension:dot>0?name.slice(dot+1).toLowerCase():null};}));
const directories=new Map([[base,list],['Q:\\',[entry('QA',true,'Q:')]]]);
list.filter(e=>e.isDir).forEach(e=>directories.set(e.path,[entry('child.txt',false,e.path)]));
let revision=0,clipboard:{paths:string[];cut:boolean}={paths:[],cut:false};
qa.uiQA={paths:{},calls:[],forbidden:[],rightDrops:[],entries:(path:string)=>directories.get(path),preferences:{update:updateExplorerPreferences,restoreDefaultFavorites}};
qa.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
qa.__TAURI_INTERNALS__={transformCallback:()=>1,unregisterCallback(){},convertFileSrc:(path:string)=>path,
  async invoke(command:string,args:any={}){
    qa.uiQA.calls.push({command,args});
    if(command==='list_directory'||command==='list_subdirectories'){
      await new Promise(resolve=>setTimeout(resolve,30));
      return (directories.get(args.path)??[]).filter(e=>command==='list_directory'||e.isDir).map(e=>({...e}));
    }
    if(command==='get_drives')return [{path:'Q:\\',label:'QA',driveType:'fixed',isCloud:false}];
    if(command==='get_special_folders')return [{name:'시험 폴더',path:base,kind:'documents'}];
    if(command==='get_quick_access_folders')return [{name:'시험 폴더',path:base,kind:'folder'}];
    if(command==='get_portable_devices')return [];
    if(command==='device_signature')return 'qa';
    if(command==='get_parent_path')return args.path===base?'Q:\\':args.path.startsWith(base+'\\')?base:null;
    if(command==='dir_signature')return String(revision);
    if(command==='get_clipboard_files')return clipboard;
    if(command==='set_clipboard_files'){clipboard={paths:args.paths,cut:args.cut};return;}
    if(command==='get_drive_capacity')return {path:'Q:\\',totalBytes:1000,freeBytes:900,usedBytes:100};
    if(command==='plugin:event|listen')return 1;
    if(['plugin:event|unlisten','prewarm_shell','prewarm_network_path'].includes(command))return;
    if(command==='check_cli_installed')return Object.fromEntries(args.names.map((name:string)=>[name,true]));
    if(command==='find_paste_conflicts')return [];
    // The Windows drop menu cannot open here: record what would be dropped where.
    // A Windows context menu is recorded and closed without an action.
    if(command==='show_shell_context_menu'||command==='show_shell_background_menu')return false;
    if(command==='shell_right_drop'){qa.uiQA.rightDrops.push({sources:args.sources,destination:args.destination});return 1;}
    if(command==='rename_item'){
      const parent=args.path.slice(0,args.path.lastIndexOf('\\')),next=parent+'\\'+args.newName;
      const items=directories.get(parent);const item=items?.find(e=>e.path===args.path);
      if(!item||!args.path.startsWith(base+'\\')||/[\\/:]/.test(args.newName))throw Error('Invalid virtual rename');
      if(items?.some(e=>e.name.toLowerCase()===args.newName.toLowerCase()))throw Error('Virtual collision');
      item.name=args.newName;item.path=next;revision++;return next;
    }
    if(command==='copy_items'||command==='move_items'){
      const target=directories.get(args.destination);if(!target||!args.destination.startsWith(base))throw Error('Invalid virtual drop');
      // Like the Rust commands: the final destination paths, so the explorer can select what was pasted.
      const landed:string[]=[];
      for(const path of args.sources){
        const parent=path.slice(0,path.lastIndexOf('\\')),items=directories.get(parent),item=items?.find(e=>e.path===path);
        // A copy into the folder the file is in makes a duplicate, named like the Rust command names it.
        const same=parent===args.destination,name=same?item?.name.replace(/(\.[^.]+)?$/,' - 복사본$1'):item?.name;
        if(!item||item.isDir||(same&&command==='move_items')||target.some(e=>e.name===name))throw Error('Unsafe virtual transfer');
        target.push({...item,name:name!,path:args.destination+'\\'+name});landed.push(args.destination+'\\'+name);
        if(command==='move_items')directories.set(parent,items!.filter(e=>e.path!==path));
      }revision++;return landed;
    }
    qa.uiQA.forbidden.push(command);throw Error('OS or unsupported action prohibited in QA host: '+command);
  },
};

const params=new URL(location.href).searchParams;
const count=Number(params.get('count')||1),zoom=Number(params.get('zoom')||1),theme=(params.get('theme')||'ink') as Theme;
document.documentElement.style.setProperty('--ui-zoom',String(zoom));
const panes=Array.from({length:count},(_,i)=>({id:'p'+i,type:'folder' as const,path:base,rowStart:count===4?Math.floor(i/2):0,colStart:count===1?0:i%2,rowSpan:count===4?1:2,colSpan:count===1?2:1}));
qa.uiQA.paths=Object.fromEntries(panes.map(pane=>[pane.id,pane.path]));
function Host(){
  const [layout,setLayout]=useState<LayoutState>({version:3,split:'2x2',nextPaneId:count,panes});
  const prohibited=()=>{throw Error('Opening another pane/application is outside explorer QA');};
  return <div className="app-shell" data-theme={theme}>
    <div style={{height:36,flexShrink:0,display:'flex',alignItems:'center',padding:'0 12px',fontSize:12,color:'var(--w-text2)'}}>격리 시험 · 탐색기 {count}개 · {zoom*100}%</div>
    <Grid layout={layout} theme={theme} onPathChange={(id,path)=>{qa.uiQA.paths[id]=path;setLayout(old=>({...old,panes:old.panes.map(p=>p.id===id?{...p,path}:p)}));}}
      onPickType={prohibited} onReconfigure={prohibited} onOpenCmd={prohibited} onMerge={prohibited} onUnmerge={prohibited}
      onThemeChange={prohibited} onSetPath={prohibited} onOpenLinked={prohibited} onPreviewSelection={()=>{}} onPreviewLock={prohibited}/>
  </div>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Host/></StrictMode>);
