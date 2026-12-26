// Writes THIRD-PARTY-LICENSES.txt from what the installer really contains: the crates linked into the
// executable and the npm packages Vite bundles. `--check` fails when the committed file is out of date.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repositoryRoot } from "./local-packages.mjs";

const APP = join(repositoryRoot, "app");
const OUTPUT = join(repositoryRoot, "THIRD-PARTY-LICENSES.txt");
const TEXTS = join(repositoryRoot, "scripts/third-party");
const TARGET = "x86_64-pc-windows-msvc";
const LICENSE_FILE = /^(licen[sc]e|copying|notice|copyright|unlicen[sc]e|third[-_]party)/i;

/** Components that live inside another package (wasm, data files) or in the installer itself, so no
 *  package manifest names them. Check this list when one of the host packages is updated. */
const EMBEDDED = [
  { name: "libheif, libde265", license: "LGPL-3.0", inside: "heic2any", url: "https://github.com/strukturag/libheif", files: ["libheif-libde265.txt"] },
  { name: "libarchive", license: "BSD-2-Clause", inside: "libarchive.js", url: "https://github.com/libarchive/libarchive", files: ["libarchive.txt"] },
  { name: "liblzma (XZ Utils)", license: "0BSD", inside: "libarchive.js", url: "https://github.com/tukaani-project/xz", files: ["xz-0BSD.txt"] },
  { name: "bzip2", license: "bzip2-1.0.6", inside: "libarchive.js, NSIS", url: "https://sourceware.org/bzip2/", files: ["nsis.txt"] },
  { name: "zlib", license: "Zlib", inside: "libarchive.js", url: "https://github.com/madler/zlib", files: ["zlib.txt"] },
  { name: "Emscripten runtime", license: "MIT OR NCSA", inside: "heic2any, libarchive.js, sql.js, pdfjs-dist", url: "https://github.com/emscripten-core/emscripten", files: ["emscripten.txt"] },
  { name: "SQLite", license: "Public Domain", inside: "sql.js", url: "https://www.sqlite.org/copyright.html", files: [] },
  { name: "OpenJPEG", license: "BSD-2-Clause", inside: "pdfjs-dist", url: "https://github.com/uclouvain/openjpeg", files: ["openjpeg.txt"] },
  { name: "Adobe CMap resources", license: "BSD-3-Clause", inside: "pdfjs-dist", url: "https://github.com/adobe-type-tools/cmap-resources", files: ["../../library/pdf-lib/node_modules/pdfjs-dist/cmaps/LICENSE"] },
  { name: "Foxit Symbol, Dingbats fonts", license: "BSD-3-Clause", inside: "pdfjs-dist", url: "https://pdfium.googlesource.com/pdfium/", files: ["../../library/pdf-lib/node_modules/pdfjs-dist/standard_fonts/LICENSE_FOXIT"] },
  ...["pako", "lie", "immediate", "readable-stream", "setimmediate"].map(name => ({ name, license: name === "pako" ? "MIT AND Zlib" : "MIT", inside: "jszip", url: `https://www.npmjs.com/package/${name}`, package: `docx-lib/node_modules/${name}` })),
  { name: "Rust standard library", license: "MIT OR Apache-2.0", inside: "tiles-explorer.exe", url: "https://github.com/rust-lang/rust", holder: "The Rust Project Contributors" },
  { name: "rhwp Rust dependencies", license: "see text", inside: "@rhwp/core", url: "https://github.com/edwardkim/rhwp/tree/v0.7.13", files: ["rhwp.md"] },
  { name: "NSIS", license: "Zlib AND bzip2-1.0.6 AND CPL-1.0", inside: "installer", url: "https://nsis.sourceforge.io/", files: ["nsis.txt"] },
  { name: "Microsoft Edge WebView2 Runtime", license: "Microsoft Software License Terms", inside: "installer", url: "https://developer.microsoft.com/microsoft-edge/webview2/", files: [] },
];

const normalize = text => text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n").map(line => line.trimEnd()).join("\n").trim();

/** Folder of the npm package a bundled module came from; undefined for our own sources. */
export function packageDirectory(moduleId) {
  const path = moduleId.replace(/^\0+/, "").split("?")[0].replaceAll("\\", "/");
  const at = path.lastIndexOf("/node_modules/");
  if (at < 0) return undefined;
  const rest = path.slice(at + "/node_modules/".length).split("/");
  return path.slice(0, at) + "/node_modules/" + rest.slice(0, rest[0].startsWith("@") ? 2 : 1).join("/");
}

/** With a free choice that includes MIT, its text is enough; otherwise every text is kept. */
export function chooseLicenseFiles(names, license = "") {
  const found = names.filter(name => LICENSE_FILE.test(name)).sort();
  const choice = /\bOR\b|\//i.test(license) && !/\bAND\b/i.test(license) && /\bMIT\b(?!-)/.test(license);
  const mit = found.filter(name => /[-_.]mit\b/i.test(name));
  if (!choice || !mit.length) return found;
  return found.filter(name => mit.includes(name) || /^(notice|copyright|third)/i.test(name));
}

/** npm allows "git+https://…", "github:owner/name" and plain "owner/name". */
const repositoryUrl = value => value?.replace(/^git\+/, "").replace(/^(?:github:)?([\w.-]+\/[\w.-]+)$/, "https://github.com/$1");

const mitText = holder => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

function licenseTexts(directory, { name, license, holder }) {
  const entries = readdirSync(directory, { withFileTypes: true });
  const files = chooseLicenseFiles(entries.filter(e => e.isFile()).map(e => e.name), license);
  // Texts that a package's own notice file refers to.
  const folder = entries.find(e => e.isDirectory() && /^licen[sc]es$/i.test(e.name));
  if (folder) files.push(...readdirSync(join(directory, folder.name)).sort().map(file => join(folder.name, file)));
  if (files.length) return files.map(file => readFileSync(join(directory, file), "utf8"));
  // Some packages publish no license file. MIT needs only the copyright line filled in.
  if (/\bMIT\b/.test(license)) return [mitText(holder || `${name} contributors`)];
  return undefined;
}

function crates() {
  const manifest = ["--locked", "--manifest-path", join(APP, "src-tauri/Cargo.toml")];
  const run = args => execFileSync("cargo", args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] });
  const linked = new Set(run(["tree", ...manifest, "-e", "normal,no-proc-macro", "--target", TARGET, "--prefix", "none", "--format", "{p}"])
    .split("\n").map(line => /^(\S+) v(\S+)/.exec(line)).filter(Boolean).map(match => `${match[1]}@${match[2]}`));
  const { packages } = JSON.parse(run(["metadata", ...manifest, "--format-version", "1", "--filter-platform", TARGET]));
  return packages.filter(p => p.source && linked.has(`${p.name}@${p.version}`)).map(p => ({
    kind: "Rust", name: p.name, version: p.version, license: p.license ?? "", url: p.repository ?? `https://crates.io/crates/${p.name}`,
    directory: dirname(p.manifest_path), holder: p.authors.map(a => a.replace(/\s*<.*>/, "")).join(", "),
  }));
}

async function npmPackages() {
  const fromApp = createRequire(join(APP, "package.json"));
  const { build } = await import(pathToFileURL(join(dirname(fromApp.resolve("vite/package.json")), "dist/node/index.js")).href);
  const directories = new Set();
  const add = id => { const directory = packageDirectory(id); if (directory) directories.add(directory); };
  const collector = () => ({
    name: "collect-packages",
    moduleParsed(info) { add(info.id); },
    generateBundle(_, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type === "asset") for (const file of item.originalFileNames ?? []) add(resolve(APP, file));
      }
    },
  });
  await build({ root: APP, configFile: join(APP, "vite.config.ts"), logLevel: "error", plugins: [collector()], worker: { plugins: () => [collector()] }, build: { write: false } });
  // Copied into public/ by vite.config.ts instead of being imported; Vite adds its own preload helper.
  directories.add(join(repositoryRoot, "library/sqlite-lib/node_modules/sql.js"));
  directories.add(join(repositoryRoot, "library/archive-lib/node_modules/libarchive.js"));
  directories.add(join(APP, "node_modules/vite"));
  const packages = new Map();
  for (const directory of directories) {
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    const repository = typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url;
    const author = typeof manifest.author === "string" ? manifest.author : manifest.author?.name;
    packages.set(`${manifest.name}@${manifest.version}`, {
      kind: "npm", name: manifest.name, version: manifest.version, license: manifest.license ?? "",
      url: manifest.homepage || repositoryUrl(repository) || `https://www.npmjs.com/package/${manifest.name}`,
      directory, holder: author?.replace(/\s*[<(].*/, ""),
    });
  }
  return [...packages.values()];
}

/** Groups identical texts so each appears once, with the components it covers. */
export function render(components) {
  const order = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1);
  const texts = new Map();
  const lines = [
    "tiles explorer - third-party software",
    "",
    "Generated by scripts/third-party-licenses.mjs. Do not edit by hand.",
    "The source code of each component is available at the address listed next to it.",
  ];
  for (const [kind, title] of [["embedded", "Components inside other packages and in the installer"], ["npm", "npm packages"], ["Rust", "Rust crates"]]) {
    lines.push("", title, "-".repeat(title.length));
    for (const c of components.filter(c => c.kind === kind).sort(order)) {
      const label = c.version ? `${c.name} ${c.version}` : c.name;
      lines.push(`${label} | ${c.license}${c.inside ? ` | in ${c.inside}` : ""} | ${c.url}`);
      for (const text of c.texts) {
        const body = normalize(text);
        if (!texts.has(body)) texts.set(body, []);
        texts.get(body).push(label);
      }
    }
  }
  for (const [body, users] of [...texts].sort(([, a], [, b]) => (a[0] < b[0] ? -1 : 1))) {
    lines.push("", "=".repeat(80), ...users, "=".repeat(80), "", body);
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const components = [...crates(), ...await npmPackages()];
  const unresolved = [];
  for (const c of components) {
    c.texts = licenseTexts(c.directory, c);
    if (!c.license || !c.texts) unresolved.push(`${c.name}@${c.version} (${c.license || "no license field"})`);
  }
  // alloc-stdlib ships from the same repository, under the same text, as alloc-no-stdlib.
  const sibling = components.find(c => c.name === "alloc-no-stdlib");
  for (const c of components) if (!c.texts && c.name === "alloc-stdlib" && sibling) {
    c.texts = sibling.texts;
    unresolved.splice(unresolved.findIndex(item => item.startsWith("alloc-stdlib@")), 1);
  }
  if (unresolved.length) throw Error(`라이선스를 확인하지 못한 구성요소: ${unresolved.join(", ")}`);
  for (const item of EMBEDDED) {
    const texts = item.package ? licenseTexts(join(repositoryRoot, "library", item.package), item)
      : item.holder ? [mitText(item.holder)]
      : item.files.map(file => readFileSync(join(TEXTS, file), "utf8"));
    components.push({ kind: "embedded", ...item, texts });
  }
  const text = render(components);
  const count = kind => components.filter(c => c.kind === kind).length;
  const summary = `Rust ${count("Rust")}개, npm ${count("npm")}개, 내장 ${count("embedded")}개`;
  if (process.argv.includes("--check")) {
    const current = existsSync(OUTPUT) ? readFileSync(OUTPUT, "utf8").replace(/\r\n/g, "\n") : "";
    if (current !== text) throw Error("THIRD-PARTY-LICENSES.txt가 현재 의존성과 다릅니다. `npm run licenses`로 다시 만드세요.");
    console.log(`제3자 고지 일치: ${summary}`);
  } else {
    writeFileSync(OUTPUT, text);
    console.log(`제3자 고지 작성: ${summary} → ${OUTPUT}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
