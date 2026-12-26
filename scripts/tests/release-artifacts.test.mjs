import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obsoleteArtifactNames, pruneArtifacts, publishInstaller, updateInstallerName, writeChecksum } from '../release-artifacts.mjs';

const keep='tiles-explorer_1.1.12_x64-setup.exe';
const old='tiles-explorer_1.1.11_x64-fast-setup.exe';
test('retention removes old generated artifacts but keeps current logs and unknown files',()=>{
 const names=[keep,old,'build-fast-2026-11-02T05-48-43-641Z.log','build-release-2026-11-02T05-48-43-641Z.json','build.log','build.json','.build.lock','notes.txt','other-setup.exe'];
 assert.deepEqual(obsoleteArtifactNames(names,keep),names.slice(1,4));
 assert.throws(()=>obsoleteArtifactNames(names,'../'+keep));
 assert.throws(()=>obsoleteArtifactNames([old],keep));
});

test('cleanup is nonrecursive and cannot run without the retained installer',()=>{
 const dir=mkdtempSync(join(tmpdir(),'tiles-artifacts-'));
 try {
  writeFileSync(join(dir,old),'previous');writeFileSync(join(dir,'build.log'),'latest log');
  assert.throws(()=>pruneArtifacts(dir,keep));assert.equal(readFileSync(join(dir,old),'utf8'),'previous');
  writeFileSync(join(dir,keep),'latest');mkdirSync(join(dir,'tiles-explorer_1.0.0_x64-setup.exe'));
  writeFileSync(join(dir,'tiles-explorer_1.0.0_x64-setup.exe','user.txt'),'untouched');
  pruneArtifacts(dir,keep);assert.deepEqual(readdirSync(dir).sort(),['build.log',keep,'tiles-explorer_1.0.0_x64-setup.exe'].sort());
 } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('publication failure preserves the previous installer; successful publication replaces complete data',()=>{
 const dir=mkdtempSync(join(tmpdir(),'tiles-publish-'));
 try {
  const dest=join(dir,keep);writeFileSync(dest,'previous');
  assert.throws(()=>publishInstaller(join(dir,'missing.exe'),dest));assert.equal(readFileSync(dest,'utf8'),'previous');
  const source=join(dir,'incoming.exe');writeFileSync(source,'complete new installer');publishInstaller(source,dest);
  assert.equal(readFileSync(dest,'utf8'),'complete new installer');assert.equal(readdirSync(dir).some(name=>name.endsWith('.pending')),false);
 } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('the checksum names the installer, and goes away together with an old one',()=>{
 const dir=mkdtempSync(join(tmpdir(),'tiles-checksum-'));
 try {
  for(const name of [old,keep]){writeFileSync(join(dir,name),name);writeChecksum(join(dir,name));}
  const hash=createHash('sha256').update(keep).digest('hex');
  assert.equal(readFileSync(join(dir,keep+'.sha256'),'utf8'),`${hash}  ${keep}\n`);
  pruneArtifacts(dir,keep);assert.deepEqual(readdirSync(dir).sort(),[keep,keep+'.sha256']);
 } finally { rmSync(dir,{recursive:true,force:true}); }
});

const update='tiles-explorer_1.1.12_x64-update.exe';
test('the update installer is named as the in-app updater expects',()=>{
 assert.equal(updateInstallerName(keep),update);
 assert.throws(()=>updateInstallerName(update));
 assert.throws(()=>updateInstallerName('other-setup.exe'));
 // The name app/src-tauri/src/update/release.rs `update_asset_name` downloads.
 assert.equal(updateInstallerName('tiles-explorer_2.1.1_x64-setup.exe'),'tiles-explorer_2.1.1_x64-update.exe');
});

test('both installers of the current build stay; older pairs and their checksums go',()=>{
 const oldUpdate='tiles-explorer_1.1.11_x64-update.exe';
 const current=[keep,keep+'.sha256',update,update+'.sha256'];
 const stale=[old,oldUpdate,oldUpdate+'.sha256'];
 assert.deepEqual(obsoleteArtifactNames([...current,...stale],[keep,update]),stale);
 assert.throws(()=>obsoleteArtifactNames([keep],[keep,update]));
 assert.throws(()=>obsoleteArtifactNames([keep],[]));
 const dir=mkdtempSync(join(tmpdir(),'tiles-pair-'));
 try {
  writeFileSync(join(dir,oldUpdate),'previous');
  writeFileSync(join(dir,keep),'full');
  assert.throws(()=>pruneArtifacts(dir,[keep,update]));assert.equal(readFileSync(join(dir,oldUpdate),'utf8'),'previous');
  publishInstaller(join(dir,keep),join(dir,update));
  for(const name of [keep,update])writeChecksum(join(dir,name));
  pruneArtifacts(dir,[keep,update]);assert.deepEqual(readdirSync(dir).sort(),[...current].sort());
 } finally { rmSync(dir,{recursive:true,force:true}); }
});
