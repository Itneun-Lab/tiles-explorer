const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {loadPure}=require('./helpers/hookFixture.cjs');
const read=file=>fs.readFileSync(path.resolve(__dirname,'../..',file),'utf8');

// Source-level guards for what the Rust unit tests and the ignored ConPTY tests (cli_launch.rs, lib.rs)
// check by running: the wiring has to stay in place.

test('pty_create starts the tab through cli_launch::tab_command off the async threads, with the id checked again after',()=>{
 const rust=read('library/cmd-lib/src-tauri/src/lib.rs');
 const create=rust.slice(rust.indexOf('pub async fn pty_create('),rust.indexOf('pub async fn pty_write('));
 assert.match(create,/spawn_blocking\(move \|\| cli_launch::tab_command\(shell\.as_deref\(\), args, cwd, None\)\)/);
 assert.match(create,/spawn_command\(cmd\)/);
 assert.doesNotMatch(create,/CommandBuilder::new\(/,'the command is built by tab_command only');
 assert.equal((create.match(/contains_key\(&id\)/g)??[]).length,2,'before and after the lookup');
 assert.match(create,/InputQueue::start\(&id, writer\)/);
});

test('tab_command: shell from System32, TERM and COLORTERM, the CLI variables',()=>{
 const rust=read('library/cmd-lib/src-tauri/src/cli_launch.rs');
 const fn=rust.slice(rust.indexOf('pub(crate) fn tab_command('),rust.indexOf('// ─── Install check'));
 assert.match(fn,/trusted_shell\(shell\.unwrap_or\("cmd\.exe"\)\)/);
 assert.match(fn,/cmd\.env\("TERM", "xterm-256color"\)/);
 assert.match(fn,/cmd\.env\("COLORTERM", "truecolor"\)/);
 assert.match(fn,/placeholders\(&args\)/);
});

test('the install check is the tab start\'s own PATH walk, side by side, with "unsure" kept apart from "missing"',()=>{
 const lib=read('library/cmd-lib/src-tauri/src/lib.rs');
 const check=lib.slice(lib.indexOf('pub async fn check_cli_installed('),lib.indexOf('} // end pub mod commands'));
 assert.match(check,/HashMap<String, Option<bool>>/);
 assert.match(check,/cli_launch::installed\(&names, terminal_env\("PATH"\), terminal_env\("PATHEXT"\), cli_launch::LOOKUP_TIMEOUT\)/);
 assert.doesNotMatch(check,/where\.exe['"]?\)|Command::new/,'no process is started: where.exe also looks in its own folder first');
 const rust=read('library/cmd-lib/src-tauri/src/cli_launch.rs');
 const walk=rust.slice(rust.indexOf('fn walk('),rust.indexOf('pub(crate) fn locate('));
 assert.match(walk,/None => unsure = true,/,'an unreadable PATH entry is skipped, not the end of the walk');
 assert.match(walk,/if unsure \{ Lookup::Unknown \} else \{ Lookup::Missing \}/);
});

test('a CLI written as a bare name or found as a batch shim makes that tab skip the current folder, and only that tab',()=>{
 const rust=read('library/cmd-lib/src-tauri/src/cli_launch.rs');
 assert.match(rust,/const NO_CURRENT_FOLDER: &str = "NoDefaultCurrentDirectoryInExePath";/);
 assert.match(rust,/Lookup::Found\(path\) if quotable\(path\) => \(quoted\(path\), is_batch\(path\)\)/,'a batch shim found by full path still needs it');
 assert.match(rust,/skip_current \|= needs;/);
 assert.match(rust,/if skip_current \{ cmd\.env\(NO_CURRENT_FOLDER, "1"\); \}/);
 assert.equal((rust.match(/cmd\.env\(NO_CURRENT_FOLDER/g)??[]).length,1,'set in one place, under `skip_current`');
});

test('pty_resize resizes outside the tab map lock, and the exit only tries that lock',()=>{
 const lib=read('library/cmd-lib/src-tauri/src/lib.rs');
 const resize=lib.slice(lib.indexOf('pub async fn pty_resize('),lib.indexOf('pub async fn pty_kill('));
 assert.match(resize,/h\.master\.clone\(\)/);
 assert.doesNotMatch(resize,/let map = state\.lock\(\)/,'the map guard is gone before resize runs');
 assert.match(resize,/let master = match state\.lock\(\) \{[^;]*\};\s*if let Some\(master\) = master \{/);
 const end=lib.slice(lib.indexOf('pub fn end_all_terminals('),lib.indexOf('pub fn shutdown_terminals'));
 assert.match(end,/map\.try_lock\(\)/);
 assert.doesNotMatch(end,/map\.lock\(\)/);
});

// cliAvail.ts as the app runs it, with invoke answered by the test and the clock moved by hand.
function availability(...answers){
 const calls=[];let now=0;const exports={};
 const cli=loadPure('../../../library/cmd-lib/src/lib/resolveShell.ts');
 const stubs={'@tauri-apps/api/core':{invoke:async(_command,args)=>{calls.push(args.names.join());return answers.shift();}},'cmd-lib/cli':cli};
 vm.runInNewContext(ts.transpileModule(read('app/src/state/cliAvail.ts'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,
  {exports,require:name=>stubs[name],Date:{now:()=>now}});
 return {...exports,calls,advance:ms=>{now+=ms;}};
}
const keys=value=>Object.keys(value).sort().join();

test('an "unknown" answer (null) is not "missing", and is cached only briefly',async()=>{
 const a=availability({claude:true,codex:null,agy:false},{claude:true,codex:true,agy:false});
 const first=await a.getCliAvailability();
 assert.equal(keys(first),'antigravity,claude','codex stays unset: the menu shows no "설치 필요" for it');
 assert.equal(first.claude,true);assert.equal(first.antigravity,false);
 a.advance(10_000);await a.getCliAvailability();assert.equal(a.calls.length,1,'cached for a moment');
 a.advance(25_000);const second=await a.getCliAvailability();
 assert.equal(a.calls.length,2,'asked again after 30 s, not after 5 minutes');
 assert.equal(second.codex,true);
 a.advance(4*60_000);await a.getCliAvailability();assert.equal(a.calls.length,2,'a complete answer keeps the 5 minute cache');
});

test('npm that could not be checked is null, so the Node.js step is not left out of the guide',async()=>{
 const a=availability({npm:null},{npm:true},{npm:false},{});
 assert.equal(await a.isNpmInstalled(),null);
 assert.equal(await a.isNpmInstalled(),true);
 assert.equal(await a.isNpmInstalled(),false);
 assert.equal(await a.isNpmInstalled(),null,'no answer for the name');
});

test('the elevated terminal is also started from System32 (ShellExecuteW looks in the project folder first)',()=>{
 const launch=read('library/cmd-lib/src-tauri/src/launch.rs');
 assert.match(launch,/trusted_shell\("cmd\.exe"\)/);
 assert.match(launch,/trusted_shell\("powershell\.exe"\)/);
 assert.doesNotMatch(launch,/Ok\(\("cmd\.exe"/);
});

test('every tab ends when the app exits: the main app and the standalone terminal app both hook RunEvent::Exit',()=>{
 const app=read('app/src-tauri/src/lib.rs');
 assert.match(app,/\.build\(context\)/);
 assert.match(app,/matches!\(event, tauri::RunEvent::Exit\) \{ cm::shutdown_terminals\(app\); \}/);
 assert.doesNotMatch(app,/\.run\(context\)/);
 const lib=read('library/cmd-lib/src-tauri/src/lib.rs');
 const run=lib.slice(lib.indexOf('pub fn run()'));
 assert.match(run,/\.build\(tauri::generate_context!\(\)\)/);
 assert.match(run,/tauri::RunEvent::Exit[\s\S]*shutdown_terminals\(app\)/);
 // Drained under the lock, ended side by side, with a limit so a stuck console cannot hold the exit.
 const end=lib.slice(lib.indexOf('pub fn end_all_terminals('),lib.indexOf('pub fn shutdown_terminals'));
 assert.match(end,/map\.drain\(\)/);
 assert.match(end,/recv_timeout\(/);
});
