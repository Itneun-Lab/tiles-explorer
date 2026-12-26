import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {resolve} from 'node:path';
import {localAliases} from '../../scripts/local-packages.mjs';

export default defineConfig({
  cacheDir:'node_modules/.vite-explorer-layout',
  plugins:[react(),{
    name:'explorer-only-boundaries',enforce:'pre',
    resolveId(source,importer){
      if(importer?.replaceAll('\\','/').endsWith('/src/components/Grid.tsx') &&
        ['../panes/CmdPane','../panes/ViewPane','./EmptyChooser'].includes(source)) return '\0qa-unused-pane';
    },
    load(id){if(id==='\0qa-unused-pane')return 'export default function Unused(){ throw Error("Non-explorer pane is outside this QA host"); }';},
  }],
  resolve:{alias:localAliases(),dedupe:['react','react-dom']},
  server:{host:'127.0.0.1',strictPort:true,fs:{allow:[resolve('..')]}},
  optimizeDeps:{entries:['tests/explorer-layout.html']},
});
