import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,resolve,basename} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const app=join(root,'app');
const args=process.argv.slice(2);
let exe=join(app,'src-tauri','target','debug','tiles-explorer.exe');
let devServer=true;
const selected=[];
let interactive=false;
// Every run uses a fresh profile, so the app would show its first-run setup wizard over each suite.
let setupWizard=false;
for(let i=0;i<args.length;i++){
  if(args[i]==='--exe'&&args[i+1])exe=resolve(args[++i]);
  else if(args[i]==='--no-dev-server')devServer=false;
  else if(args[i]==='--suite'&&args[i+1]){
    const suite=args[++i];
    if(basename(suite)!==suite||!suite.endsWith('.mjs')||!existsSync(join(app,'tests',suite)))throw Error(`Invalid suite: ${suite}`);
    selected.push(suite);
  }
  else if(args[i]==='--interactive')interactive=true;
  else if(args[i]==='--setup-wizard')setupWizard=true;
  else throw Error(`Unknown argument: ${args[i]}`);
}
if(process.platform!=='win32'||!existsSync(exe))throw Error('Windows app required. Build it with npm --prefix app run tauri -- build --debug --no-bundle first, or pass --exe <installed-app> --no-dev-server.');
const output=join(root,'.cache','explorer-qa',new Date().toISOString().replace(/[:.]/g,'-'));
mkdirSync(output,{recursive:true});
const suites=selected.length?selected:['explorer-stability.native.mjs','explorer-actions.native.mjs','native-functional.mjs','explorer-favorites.native.mjs','benchmark-features.native.mjs','tab-switch-stability.native.mjs','tab-switch-viewers.native.mjs'];
const results=[];let server;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const start=(file,args,options={})=>{const process=spawn(file,args,{cwd:app,windowsHide:true,stdio:['ignore','pipe','pipe'],...options});process.on('error',()=>{});return process;};
const stop=async process=>{
  if(!process?.pid||process.exitCode!==null)return;
  await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(process.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.on('error',resolve);killer.on('exit',resolve);});
};
async function available(){try{return (await fetch('http://127.0.0.1:5413/',{signal:AbortSignal.timeout(1000)})).ok;}catch{return false;}}
try{
  if(devServer&&!await available()){
    server=start(process.env.ComSpec??'cmd.exe',['/d','/c','npm.cmd run dev -- --host 127.0.0.1']);
    let log='';server.stdout.on('data',data=>{log+=data;});server.stderr.on('data',data=>{log+=data;});
    let ready=false;
    for(let i=0;i<100;i++){if(await available()){ready=true;break;}if(server.exitCode!==null)throw Error(`Development server stopped: ${log}`);await delay(100);}
    if(!ready)throw Error(`Development server not ready: ${log}`);
  }
  for(const suite of suites){
    // A fresh OS-assigned debug port and profile prevent tests from sharing application state.
    const {createServer}=await import('node:net');const reservation=createServer();
    await new Promise((resolve,reject)=>{reservation.once('error',reject);reservation.listen(0,'127.0.0.1',resolve);});
    const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
    const env={...process.env,NATIVE_QA_ISOLATED:'1',NATIVE_CDP_PORT:String(port),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port}`,WEBVIEW2_USER_DATA_FOLDER:join(output,suite.replace('.mjs','')),TILES_EXPLORER_NO_SETUP_WIZARD:'1'};
    if(setupWizard)delete env.TILES_EXPLORER_NO_SETUP_WIZARD; // setup-wizard.native.mjs
    const native=start(exe,[],{env,windowsHide:!interactive});let appLog='';native.stdout.on('data',data=>{appLog+=data;});native.stderr.on('data',data=>{appLog+=data;});
    env.NATIVE_QA_APP_PID=String(native.pid);
    env.NATIVE_QA_INTERACTIVE=interactive?'1':'0';
    let test;
    try{
      test=start(process.execPath,[join(app,'tests',suite)],{env});let log='';
      test.stdout.on('data',data=>{log+=data;process.stdout.write(data);});test.stderr.on('data',data=>{log+=data;process.stderr.write(data);});
      const timer=setTimeout(()=>{void stop(test);},90000);
      let code;try{code=await new Promise((resolve,reject)=>{test.once('error',reject);test.once('exit',resolve);});}finally{clearTimeout(timer);}
      writeFileSync(join(output,suite+'.log'),log);
      results.push({suite,passed:code===0});
      if(code!==0)throw Error(`${suite} failed (${code}). Evidence: ${output}`);
    }finally{await stop(test);await stop(native);writeFileSync(join(output,suite+'.app.log'),appLog);}
  }
  console.log(`PASS ${suites.length} isolated native suites. Evidence: ${output}`);
}finally{
  await stop(server);
  writeFileSync(join(output,'results.json'),JSON.stringify({exe,devServer,results,completed:results.length===suites.length&&results.every(result=>result.passed)},null,2));
}
