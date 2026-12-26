import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { localAliases } from '../../scripts/local-packages.mjs';

// Isolated browser regression host: use real renderers without a Tauri process.
export default defineConfig({
  cacheDir: 'node_modules/.vite-document-regression',
  plugins: [{
    name:'isolated-render-counters',enforce:'pre',
    transform(code,id){
      const file=id.replaceAll('\\','/');
      if(!['/panes/FolderPane.tsx','/panes/ViewPane.tsx','/components/FileTree.tsx'].some(suffix=>file.endsWith(suffix)))return;
      return code.replace(/(export default function (FolderPane|ViewPane|FileTree)\([\s\S]*?\)\s*\{)/,(_all,signature,name)=>{
        const key=name==='FileTree'?`'FileTree:'+currentPath`:`'${name}:'+pane.id`;
        return signature+`\nif(typeof window!=='undefined'&&(window as any).__renderMetrics){const metrics=(window as any).__renderMetrics;const key=${key};metrics[key]=(metrics[key]??0)+1;}\n`;
      });
    },
  },react()],
  resolve: { alias: localAliases(), dedupe: ['react', 'react-dom'] },
  server: { host: '127.0.0.1', port: 5414, strictPort: true, fs: { allow: [resolve('..')] } },
  optimizeDeps: { entries: ['tests/document-viewers.html', 'tests/media-viewer.html','tests/workspace-v2.html'], exclude: ['@rhwp/core'] },
});
