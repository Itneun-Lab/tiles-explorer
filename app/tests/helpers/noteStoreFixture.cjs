const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');

exports.noteStoreFixture = function(storage, lease = acquired => { acquired(true); return () => {}; }, globals = {}) {
  const exports={}, adapter={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)};
  const source=fs.readFileSync(path.resolve(__dirname,'../../../library/note-lib/src/state/noteStore.ts'),'utf8');
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,
    {exports,localStorage:adapter,setTimeout,clearTimeout,...globals});
  return {noteStore:exports.createNoteStore(adapter,lease===null?undefined:lease),key:exports.NOTE_STORE_KEY};
};
