import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, statSync, utimesSync, unlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshotOutput, preserveUnchangedOutput } from '../build-output-cache.mjs';
function fixture(t) {
 const dir = mkdtempSync(join(tmpdir(), 'tiles-output-test-'));
 t.after(() => rmSync(dir, {recursive:true,force:true}));
 const file = join(dir,'index.html'); writeFileSync(file,'original'); utimesSync(file,1000,1000);
 return {dir,file};
}
test('identical regenerated output restores its prior modification time', t => {
 const {dir,file} = fixture(t); const before=snapshotOutput(dir);
 writeFileSync(file,'original');
 assert.equal(preserveUnchangedOutput(dir,before),true);
 assert.equal(statSync(file).mtimeMs,1000000);
});
for (const change of ['changed','added','removed']) test(`${change} output invalidates the whole output tree`, t => {
 const {dir,file}=fixture(t); const extra=join(dir,'extra.js'); writeFileSync(extra,'old');
 const before=snapshotOutput(dir); writeFileSync(file,'original');
 if(change==='changed')writeFileSync(extra,'new');
 if(change==='added')writeFileSync(join(dir,'new.js'),'new');
 if(change==='removed')unlinkSync(extra);
 assert.equal(preserveUnchangedOutput(dir,before),false);
 assert.ok(statSync(file).mtimeMs>1000000);
});
