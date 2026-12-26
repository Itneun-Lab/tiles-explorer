const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {loadPure}=require('./helpers/hookFixture.cjs');
const {APP_SHORTCUTS}=loadPure('../../src/state/appShortcuts.ts');
const read=file=>fs.readFileSync(path.join(__dirname,'../..',file),'utf8');

test('the F1 help lists the pane keys, and every entry is a key combination, not a command to copy or run',()=>{
 const entries=APP_SHORTCUTS.groups.flatMap(group=>group.commands);
 assert.ok(entries.some(entry=>entry.cmd==='Alt+1 ~ Alt+9'&&/패널/.test(entry.desc)));
 for(const entry of entries)assert.equal(entry.keys,true,entry.cmd);
 assert.equal(new Set(entries.map(entry=>entry.cmd)).size,entries.length,'no duplicates');
});
test('the help puts the host categories first and hides copy and run for key combinations',()=>{
 const help=read('library/cmd-lib/src/components/CommandHelp.tsx');
 assert.match(help,/const categories = useMemo\(\(\) => \[\.\.\.\(extraCategories \?\? \[\]\), \.\.\.HELP_CATEGORIES\]/);
 assert.match(help,/useState\(categories\[0\]\.id\)/);
 assert.match(help,/\{!isComment && !c\.keys && \(\s*<div className="cm-help-actions">/);
 assert.match(read('app/src/panes/viewers/CommandHelp.tsx'),/extraCategories=\{extra\}/);
});
