const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {loadPure}=require('./helpers/hookFixture.cjs');
const cli=loadPure('../../../library/cmd-lib/src/lib/resolveShell.ts');
const line=o=>{const r=cli.resolveShell(o);assert.equal(r.shell,'cmd.exe');assert.equal(r.args[0],'/k');assert.equal(r.args.length,2);return r.args[1];};
// chcp by full path: cmd.exe expands %SystemRoot% before it parses the line, so nothing is looked up in the tab's folder.
const CHCP='%SystemRoot%\\System32\\chcp.com 65001 >nul';
// The CLI by %TILES_CLI_<NAME>%: pty_create puts its full path from PATH into that variable (cli_launch.rs).
const CODEX='%TILES_CLI_CODEX%',CLAUDE='%TILES_CLI_CLAUDE%',AGY='%TILES_CLI_AGY%';

test('codex always starts without the app-server daemon, on both sides of the resume fallback',()=>{
 assert.equal(line({kind:'codex'}),`${CHCP} & ${CODEX} --no-daemon`);
 assert.equal(line({kind:'codex',yolo:true}),`${CHCP} & ${CODEX} --no-daemon --dangerously-bypass-approvals-and-sandbox`);
 assert.equal(line({kind:'codex',yolo:true,resume:true}),
  `${CHCP} & (${CODEX} resume --last --no-daemon --dangerously-bypass-approvals-and-sandbox || ${CODEX} --no-daemon --dangerously-bypass-approvals-and-sandbox)`);
});

test('claude and antigravity get no daemon flag',()=>{
 assert.equal(line({kind:'claude',resume:true}),`${CHCP} & (${CLAUDE} --continue || ${CLAUDE})`);
 assert.equal(line({kind:'antigravity',yolo:true}),`${CHCP} & ${AGY} --dangerously-skip-permissions`);
});

test('no program in a tab start line is named bare: chcp and the CLI would be looked up in the tab\'s folder first',()=>{
 const named=/\b(chcp|claude|codex|agy)\b/i;
 for(const kind of cli.CLI_KINDS) for(const o of [{},{yolo:true},{resume:true},{yolo:true,resume:true}]){
  const r=cli.resolveShell({kind,...o});
  if(kind==='powershell'){assert.equal(r.shell,'powershell.exe');continue;}
  // Whatever is left after the full-path forms are taken out names no program.
  const rest=r.args[1].split(CHCP).join('').replace(/%TILES_CLI_[A-Z]+%/g,'');
  assert.doesNotMatch(rest,named,`${kind} ${JSON.stringify(o)}: ${r.args[1]}`);
  assert.ok(r.args[1].startsWith(CHCP),'chcp comes first, by full path');
 }
});

test('the plain cmd tab sets UTF-8 with the System32 chcp; the shell itself is made a System32 path by pty_create',()=>{
 assert.equal(JSON.stringify(cli.resolveShell({kind:'cmd'})),JSON.stringify({shell:'cmd.exe',args:['/k',CHCP]}));
 assert.equal(cli.resolveShell({kind:'powershell'}).shell,'powershell.exe');
});

test('the variable names written here are the ones Rust fills in',()=>{
 const rust=fs.readFileSync(path.resolve(__dirname,'../../library/cmd-lib/src-tauri/src/cli_launch.rs'),'utf8');
 assert.match(rust,/pub\(crate\) const CLI_ENV_PREFIX: &str = "TILES_CLI_";/);
 for(const kind of ['claude','codex','antigravity']) assert.match(line({kind}),new RegExp(`%TILES_CLI_${cli.CLI_META[kind].binary.toUpperCase()}%`));
});
