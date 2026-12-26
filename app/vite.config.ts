import { defineConfig, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import { existsSync, createReadStream, statSync, copyFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { localAliases, localPackages } from "../scripts/local-packages.mjs";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;
const __dirname = dirname(fileURLToPath(import.meta.url));

/** libarchive.js ships `worker-bundle.js` + `libarchive.wasm` as siblings
 *  that the worker loads via a runtime `fetch()` relative to its own URL.
 *  Vite's `?url` import would hash-rename the worker and orphan the .wasm.
 *
 *  Dev mode: a custom middleware streams the two files directly from
 *  archive-lib's node_modules — bypasses Vite's transform pipeline + SPA
 *  fallback entirely (which was misrouting our requests to index.html).
 *
 *  Prod build: same files are copied into `public/libarchive/` via the
 *  `buildStart` hook so Vite includes them in dist/. */
function libarchiveAssetsPlugin(): PluginOption {
  const SRC_DIR = resolve(
    __dirname,
    "../library/archive-lib/node_modules/libarchive.js/dist",
  );
  const DST_DIR = resolve(__dirname, "public/libarchive");
  const FILES: Record<string, string> = {
    "/libarchive/worker-bundle.js": "worker-bundle.js",
    "/libarchive/libarchive.wasm": "libarchive.wasm",
  };
  const MIMES: Record<string, string> = {
    ".js": "application/javascript; charset=utf-8",
    ".wasm": "application/wasm",
  };

  return {
    name: "libarchive-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? "").split("?")[0];
        const filename = FILES[url];
        if (!filename) return next();
        const filePath = resolve(SRC_DIR, filename);
        if (!existsSync(filePath)) {
          res.statusCode = 404;
          res.end(`libarchive asset not found: ${filename}`);
          return;
        }
        const ext = filename.endsWith(".wasm") ? ".wasm" : ".js";
        const st = statSync(filePath);
        res.setHeader("Content-Type", MIMES[ext]);
        res.setHeader("Content-Length", String(st.size));
        res.setHeader("Cache-Control", "public, max-age=3600");
        createReadStream(filePath).pipe(res);
      });
    },
    // For `vite build`, drop the same pair into public/ so Vite folds them
    // into dist/ (production bundle ships them at the same paths).
    buildStart() {
      for (const fileName of Object.values(FILES)) {
        if (!existsSync(resolve(SRC_DIR, fileName))) {
          this.error(`Required libarchive asset missing: ${fileName}. Run npm run setup from the repository root.`);
        }
      }
      mkdirSync(DST_DIR, { recursive: true });
      for (const fileName of Object.values(FILES)) {
        const src = resolve(SRC_DIR, fileName);
        const dst = resolve(DST_DIR, fileName);
        copyFileSync(src, dst);
      }
    },
  };
}

/** sql.js (sqlite-lib) loads its `sql-wasm.wasm` at runtime via the
 *  `locateFile: f => `/sqlite/${f}`` hook. Same approach as libarchive:
 *  dev serves the .wasm straight from sqlite-lib's node_modules; prod copies
 *  it into `public/sqlite/` so Vite folds it into dist/. */
function sqliteAssetsPlugin(): PluginOption {
  const SRC_DIR = resolve(
    __dirname,
    "../library/sqlite-lib/node_modules/sql.js/dist",
  );
  const DST_DIR = resolve(__dirname, "public/sqlite");
  // sql.js 1.14 resolves to its browser build in a bundler, and that build asks for
  // `sql-wasm-browser.wasm`. With only `sql-wasm.wasm` shipped the request fell through to index.html
  // and no database could be opened.
  const FILES: Record<string, string> = {
    "/sqlite/sql-wasm.wasm": "sql-wasm.wasm",
    "/sqlite/sql-wasm-browser.wasm": "sql-wasm-browser.wasm",
  };

  return {
    name: "sqlite-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? "").split("?")[0];
        const filename = FILES[url];
        if (!filename) return next();
        const filePath = resolve(SRC_DIR, filename);
        if (!existsSync(filePath)) {
          res.statusCode = 404;
          res.end(`sqlite asset not found: ${filename}`);
          return;
        }
        const st = statSync(filePath);
        res.setHeader("Content-Type", "application/wasm");
        res.setHeader("Content-Length", String(st.size));
        res.setHeader("Cache-Control", "public, max-age=3600");
        createReadStream(filePath).pipe(res);
      });
    },
    buildStart() {
      for (const fileName of Object.values(FILES)) {
        if (!existsSync(resolve(SRC_DIR, fileName))) {
          this.error(`Required sqlite asset missing: ${fileName}. Run npm run setup from the repository root.`);
        }
      }
      mkdirSync(DST_DIR, { recursive: true });
      for (const fileName of Object.values(FILES)) {
        const src = resolve(SRC_DIR, fileName);
        const dst = resolve(DST_DIR, fileName);
        copyFileSync(src, dst);
      }
    },
  };
}

// 이 앱은 package.json의 로컬 라이브러리를 `file:` 로 선언해 '소스째' 소비한다. Vite 의 dep
// 옵티마이저가 이들을 node_modules 의존성으로 보고 pre-bundle + 캐시(.vite/deps)
// 하면, 라이브러리 소스를 고쳐도 dev 서버가 옛 번들을 내보내 변경이 반영되지 않는다.
// optimizeDeps.exclude 로 제외해 항상 소스에서 신선하게 읽고 HMR 이 먹게 한다.
const LOCAL_LIBS = localPackages().map(pkg => pkg.name);

// 각 라이브러리의 실제 소스 위치에서 의존성을 미리 탐색한다. 앱 루트에서
// 라이브러리 전용 의존성을 include하면 독립 설치 구조에서 해석할 수 없다.
// WASM/worker를 자체 로드하는 패키지는 계속 최적화에서 제외한다.
const LOCAL_ALIASES = localAliases();
const LOCAL_ENTRIES = LOCAL_ALIASES
  .filter(alias => /\.[cm]?[jt]sx?$/.test(alias.replacement))
  .map(alias => alias.replacement.replaceAll("\\", "/"));

export default defineConfig(async () => ({
  plugins: [react(), libarchiveAssetsPlugin(), sqliteAssetsPlugin()],
  resolve: { alias: LOCAL_ALIASES, dedupe: ["react", "react-dom"] },
  clearScreen: false,
  optimizeDeps: {
    exclude: [...LOCAL_LIBS, "@rhwp/core", "libarchive.js"],
    entries: [resolve(__dirname, "index.html").replaceAll("\\", "/"), ...LOCAL_ENTRIES],
  },
  server: {
    port: 5413,
    strictPort: true,
    host: host || "127.0.0.1",
    hmr: host
      ? { protocol: "ws", host, port: 1421 }
      : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks: { react: ["react", "react-dom"] },
      },
    },
  },
}));
