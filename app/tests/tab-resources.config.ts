import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { localAliases } from '../../scripts/local-packages.mjs';

// Exercise the production Grid with lightweight native/rendering boundaries.
export default defineConfig({
  cacheDir: 'node_modules/.vite-tab-regression',
  plugins: [react(), {
    name: 'resource-lifecycle-fixtures',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer?.replaceAll('\\', '/').endsWith('/src/components/Grid.tsx')) return;
      if (source === '../panes/CmdPane') return '\0test-terminal';
      if (source === '../panes/ViewPane') return '\0test-viewer';
      if (['../panes/FolderPane', './EmptyChooser'].includes(source)) return '\0test-unused';
    },
    load(id) {
      if (!id.startsWith('\0test-')) return;
      const kind = id.slice('\0test-'.length);
      return `import { createElement, useEffect } from 'react';
        export default function Boundary({pane}) {
          useEffect(() => {
            const key = '${kind}:' + pane.path;
            window.resourceEvents.push('mount:' + key);
            return () => window.resourceEvents.push('unmount:' + key);
          }, []);
          return createElement('div', {'data-resource-kind':'${kind}', 'data-resource-id':pane.path});
        }`;
    },
  }],
  resolve: { alias: localAliases(), dedupe: ['react', 'react-dom'] },
  server: { host: '127.0.0.1', port: 5415, strictPort: true, fs: { allow: [resolve('..')] } },
  optimizeDeps: { entries: ['tests/tab-resources.html','tests/tab-groups.html'] },
});
