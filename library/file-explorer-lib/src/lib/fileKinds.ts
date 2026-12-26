// Which icon a file gets. No imports, so tests can load it alone (icons.tsx draws the result).
//
// Order: the exact file name (Dockerfile, .gitignore, package.json), then a compound ending (.d.ts,
// .vcxproj.filters), then the start of the name (README, LICENSE, .env.local), then the extension.
// Names are compared in lower case. The extension is read from the name the way the file list does
// (the part after the last dot; a name that starts with its only dot, like .gitignore, has none).
//
// Badges carry at most three characters: at 16 px a fourth letter is unreadable. Concepts without a
// short label get a picture instead (solution, project, package, key, disk image, git, container,
// lock, settings), so a Visual Studio folder shows App.sln, App.csproj and Program.cs as three shapes.
// An extension that means different things to different people shows the extension itself, never a
// guessed kind: .obj (3D model or build object file), .key (private key or Keynote), .pub (public key
// or Publisher), .cat (security catalog), .img (disk or picture).

export type FileKind =
  | { kind: 'badge'; bg: string; label: string; color?: string }
  /** Project file (csproj, vcxproj…): a folder-shaped badge in the language's colour. */
  | { kind: 'project'; bg: string; label: string; color?: string }
  /** Package (nupkg, jar, whl, apk…): a box on a coloured tile. */
  | { kind: 'package'; bg: string }
  | { kind: 'image' } | { kind: 'video' } | { kind: 'audio' } | { kind: 'archive' }
  | { kind: 'exe' } | { kind: 'syslib' }
  | { kind: 'solution' } | { kind: 'cert' } | { kind: 'disk' } | { kind: 'git' }
  | { kind: 'container' } | { kind: 'lock' } | { kind: 'config' };

type Spec = FileKind;
const badge = (bg: string, label: string, color?: string): Spec => (color ? { kind: 'badge', bg, label, color } : { kind: 'badge', bg, label });
const project = (bg: string, label: string, color?: string): Spec => (color ? { kind: 'project', bg, label, color } : { kind: 'project', bg, label });
const packageOf = (bg: string): Spec => ({ kind: 'package', bg });
const plain = (kind: 'image' | 'video' | 'audio' | 'archive' | 'exe' | 'syslib' | 'solution' | 'cert' | 'disk' | 'git' | 'container' | 'lock' | 'config'): Spec => ({ kind });

// Language colours shared by source files and their project files.
const C = {
  word: '#1e5dab', excel: '#1f7244', powerpoint: '#c63d18', js: '#d4a017', ts: '#2b73c0', py: '#3776ab',
  rust: '#a85023', go: '#00add8', java: '#b07219', csharp: '#68217a', cpp: '#00599c', vb: '#5d3f8f',
  fsharp: '#2f6f99', xml: '#0d6e9c', data: '#a16207', muted: '#4b5563', build: '#64748b', msbuild: '#5b4a8b',
  ps: '#1b4a8a', hwp: '#1f6fb5', subtitle: '#6d28d9', db: '#6b5e8f', font: '#374151', model: '#3d6b8f',
};
const DARK = '#1a1a1a';

const EXT: Record<string, Spec> = {
  // ---- Microsoft Office ----
  doc: badge(C.word, 'W'), docx: badge(C.word, 'W'), docm: badge(C.word, 'W'), dot: badge(C.word, 'W'), dotx: badge(C.word, 'W'), dotm: badge(C.word, 'W'),
  rtf: badge(C.word, 'RTF'),
  xls: badge(C.excel, 'X'), xlsx: badge(C.excel, 'X'), xlsm: badge(C.excel, 'X'), xlsb: badge(C.excel, 'X'), xltx: badge(C.excel, 'X'), xltm: badge(C.excel, 'X'),
  csv: badge(C.excel, 'CSV'), tsv: badge(C.excel, 'TSV'),
  ppt: badge(C.powerpoint, 'P'), pptx: badge(C.powerpoint, 'P'), pptm: badge(C.powerpoint, 'P'), pps: badge(C.powerpoint, 'P'), ppsx: badge(C.powerpoint, 'P'), potx: badge(C.powerpoint, 'P'),
  one: badge('#7719aa', 'N'), vsd: badge('#3955a3', 'V'), vsdx: badge('#3955a3', 'V'), mpp: badge('#31752f', 'PJ'),
  msg: badge('#0f6cbd', 'MSG'), eml: badge('#0f6cbd', 'EML'),
  // ---- Hancom / OpenDocument / other documents ----
  hwp: badge(C.hwp, 'HWP'), hwpx: badge(C.hwp, 'HWP'), hwt: badge(C.hwp, 'HWT'), cell: badge('#2e7d32', 'CEL'), show: badge('#c2410c', 'SHW'),
  odt: badge(C.word, 'ODT'), ods: badge(C.excel, 'ODS'), odp: badge(C.powerpoint, 'ODP'),
  pdf: badge('#b91c1c', 'PDF'), xps: badge('#1e40af', 'XPS'), oxps: badge('#1e40af', 'XPS'), epub: badge('#4d7c0f', 'EPB'),
  md: badge('#475569', 'MD'), markdown: badge('#475569', 'MD'), mdx: badge('#475569', 'MDX'), rst: badge('#475569', 'RST'), tex: badge('#3d6a73', 'TEX'),
  txt: badge('#64748b', 'TXT'), log: badge('#64748b', 'LOG'),
  // ---- Subtitles ----
  srt: badge(C.subtitle, 'SUB'), smi: badge(C.subtitle, 'SUB'), vtt: badge(C.subtitle, 'SUB'), ass: badge(C.subtitle, 'SUB'), ssa: badge(C.subtitle, 'SUB'), sub: badge(C.subtitle, 'SUB'),
  // ---- Web / Markup ----
  html: badge('#e44d26', 'HTM'), htm: badge('#e44d26', 'HTM'), xhtml: badge('#e44d26', 'HTM'),
  css: badge('#1572b6', 'CSS'), scss: badge('#cd6799', 'SCS'), sass: badge('#cd6799', 'SAS'), less: badge('#1d365d', 'LES'),
  xml: badge(C.xml, 'XML'), xsd: badge(C.xml, 'XSD'), xsl: badge(C.xml, 'XSL'), xslt: badge(C.xml, 'XSL'), xaml: badge('#0c54c2', 'XAM'),
  vue: badge('#41b883', 'VUE', '#10261c'), svelte: badge('#ff3e00', 'SV'), astro: badge('#7e3ff2', 'AST'),
  cshtml: badge('#512bd4', 'RZ'), razor: badge('#512bd4', 'RZ'),
  wasm: badge('#654ff0', 'WA'), graphql: badge('#e10098', 'GQL'), gql: badge('#e10098', 'GQL'),
  svg: plain('image'),
  // ---- Code / Languages ----
  js: badge(C.js, 'JS', DARK), mjs: badge(C.js, 'JS', DARK), cjs: badge(C.js, 'JS', DARK), jsx: badge(C.js, 'JSX', DARK),
  ts: badge(C.ts, 'TS'), mts: badge(C.ts, 'TS'), cts: badge(C.ts, 'TS'), tsx: badge(C.ts, 'TSX'),
  py: badge(C.py, 'PY'), pyw: badge(C.py, 'PY'), pyi: badge(C.py, 'PYI'), ipynb: badge('#f37626', 'NB', DARK),
  rs: badge(C.rust, 'RS'), go: badge(C.go, 'GO', '#0a2540'),
  java: badge(C.java, 'JV'), kt: badge('#7f52ff', 'KT'), kts: badge('#7f52ff', 'KT'), scala: badge('#dc322f', 'SC'), groovy: badge('#4298b8', 'GRV'),
  swift: badge('#fa7343', 'SWF', DARK), rb: badge('#b81b1b', 'RB'), php: badge('#777bb4', 'PHP'), pl: badge('#39457e', 'PL'), pm: badge('#39457e', 'PM'),
  lua: badge('#00007c', 'LUA'), r: badge('#276dc3', 'R'), dart: badge('#0175c2', 'DRT'), zig: badge('#f7a41d', 'ZIG', DARK), jl: badge('#9558b2', 'JL'),
  hs: badge('#5e5086', 'HS'), ex: badge('#4b275f', 'EX'), exs: badge('#4b275f', 'EX'), erl: badge('#a90533', 'ERL'), clj: badge('#5881d8', 'CLJ'),
  c: badge('#5577a0', 'C'), h: badge('#5577a0', 'H'),
  cpp: badge(C.cpp, 'C++'), cc: badge(C.cpp, 'C++'), cxx: badge(C.cpp, 'C++'), hpp: badge(C.cpp, 'H++'), hh: badge(C.cpp, 'H++'), hxx: badge(C.cpp, 'H++'), inl: badge(C.cpp, 'INL'), ipp: badge(C.cpp, 'H++'),
  m: badge('#438eff', 'M'), mm: badge('#438eff', 'MM'), cu: badge('#5f8a00', 'CU'), asm: badge('#6e4c13', 'ASM'), s: badge('#6e4c13', 'ASM'),
  cs: badge(C.csharp, 'C#'), csx: badge(C.csharp, 'C#'), vb: badge(C.vb, 'VB'), fs: badge(C.fsharp, 'F#'), fsx: badge(C.fsharp, 'F#'), fsi: badge(C.fsharp, 'F#'),
  sql: badge('#c26a00', 'SQL'), proto: badge('#3b6fd4', 'PB'),
  // ---- Visual Studio / MSBuild ----
  sln: plain('solution'), slnx: plain('solution'), slnf: plain('solution'),
  csproj: project(C.csharp, 'C#'), vbproj: project(C.vb, 'VB'), fsproj: project(C.fsharp, 'F#'), vcxproj: project(C.cpp, 'C++'), vcproj: project(C.cpp, 'C++'),
  sqlproj: project('#c26a00', 'SQL'), pyproj: project(C.py, 'PY'), njsproj: project(C.js, 'JS', DARK), esproj: project(C.js, 'JS', DARK),
  shproj: project(C.csharp, 'SH'), wapproj: project('#0f6cbd', 'APP'), wixproj: project('#b22222', 'WIX'), dcproj: project('#1d63ed', 'DCK'), proj: project(C.msbuild, 'PRJ'),
  props: badge(C.msbuild, 'MSB'), targets: badge(C.msbuild, 'MSB'), filters: badge(C.muted, 'FLT'),
  resx: badge('#7a5195', 'RES'), resw: badge('#7a5195', 'RES'), rc: badge('#7a5195', 'RC'), def: badge(C.muted, 'DEF'), natvis: badge(C.muted, 'NV'),
  config: plain('config'), settings: plain('config'), manifest: plain('config'), appxmanifest: plain('config'), runsettings: plain('config'), ruleset: plain('config'),
  nuspec: badge('#004880', 'NU'), nupkg: packageOf('#004880'), snupkg: packageOf('#004880'), vsix: packageOf('#68217a'),
  // Build output: present in every build folder, so kept quiet.
  pdb: badge(C.muted, 'PDB'), ilk: badge(C.muted, 'ILK'), exp: badge(C.muted, 'EXP'), tlog: badge(C.muted, 'LOG'), idb: badge(C.muted, 'IDB'),
  pch: badge(C.muted, 'PCH'), ipch: badge(C.muted, 'PCH'), iobj: badge(C.muted, 'OBJ'), ipdb: badge(C.muted, 'PDB'), map: badge(C.muted, 'MAP'),
  lib: plain('syslib'), a: plain('syslib'), o: plain('syslib'), node: plain('syslib'), so: plain('syslib'), dylib: plain('syslib'),
  // ---- Build tools ----
  cmake: badge('#064f8c', 'CMK'), mk: badge(C.build, 'MK'), gradle: badge('#02303a', 'GRD'), bazel: badge('#43a047', 'BZL'),
  // ---- Data / Config ----
  json: badge(C.data, '{ }'), jsonc: badge(C.data, '{ }'), json5: badge(C.data, '{ }'), jsonl: badge(C.data, '{ }'), ndjson: badge(C.data, '{ }'),
  yml: badge('#7c2d92', 'YML'), yaml: badge('#7c2d92', 'YML'), toml: badge('#9c6633', 'TML'),
  ini: badge('#6b7280', 'INI'), cfg: badge('#6b7280', 'CFG'), conf: badge('#6b7280', 'CNF'), properties: badge('#6b7280', 'PRP'), inf: badge('#6b7280', 'INF'),
  env: badge(C.data, 'ENV'), reg: badge('#0e7490', 'REG'), parquet: badge('#3a5f91', 'PQ'),
  lock: plain('lock'),
  // ---- Shell ----
  sh: badge('#2e6e4e', '$'), bash: badge('#2e6e4e', '$'), zsh: badge('#2e6e4e', '$'), fish: badge('#2e6e4e', '$'),
  bat: badge('#3a4658', 'BAT'), cmd: badge('#3a4658', 'CMD'), vbs: badge('#3a4658', 'VBS'), ahk: badge('#334a2c', 'AHK'),
  ps1: badge(C.ps, 'PS1'), psm1: badge(C.ps, 'PSM'), psd1: badge(C.ps, 'PSD'),
  // ---- Diff / temporary ----
  diff: badge('#3f6212', 'DIF'), patch: badge('#3f6212', 'DIF'),
  bak: badge(C.muted, 'BAK'), tmp: badge(C.muted, 'TMP'), temp: badge(C.muted, 'TMP'), old: badge(C.muted, 'OLD'), swp: badge(C.muted, 'SWP'),
  crdownload: badge(C.muted, '…'), part: badge(C.muted, '…'), torrent: badge('#2f6e2f', 'TOR'),
  // ---- Design files ----
  psd: badge('#001e36', 'PS', '#31a8ff'), ai: badge('#330000', 'AI', '#ff9a00'), eps: badge('#5c4a2d', 'EPS'), fig: badge('#1e1e1e', 'FIG', '#a259ff'), xd: badge('#2e001f', 'XD', '#ff61f6'),
  // ---- Images / Video / Audio ----
  jpg: plain('image'), jpeg: plain('image'), jfif: plain('image'), png: plain('image'), gif: plain('image'), bmp: plain('image'), webp: plain('image'),
  ico: plain('image'), tiff: plain('image'), tif: plain('image'), avif: plain('image'), heic: plain('image'), heif: plain('image'), jxl: plain('image'),
  emf: plain('image'), wmf: plain('image'), raw: plain('image'), dng: plain('image'), cr2: plain('image'), cr3: plain('image'), nef: plain('image'), arw: plain('image'), orf: plain('image'), rw2: plain('image'),
  mp4: plain('video'), mkv: plain('video'), avi: plain('video'), mov: plain('video'), wmv: plain('video'), flv: plain('video'), webm: plain('video'), m4v: plain('video'),
  mpg: plain('video'), mpeg: plain('video'), m2ts: plain('video'), '3gp': plain('video'), vob: plain('video'), ogv: plain('video'), rmvb: plain('video'),
  mp3: plain('audio'), wav: plain('audio'), flac: plain('audio'), aac: plain('audio'), ogg: plain('audio'), m4a: plain('audio'),
  opus: plain('audio'), wma: plain('audio'), mid: plain('audio'), midi: plain('audio'), aiff: plain('audio'), aif: plain('audio'), amr: plain('audio'), ape: plain('audio'),
  // ---- Archives / packages / disk images ----
  zip: plain('archive'), rar: plain('archive'), '7z': plain('archive'), tar: plain('archive'), gz: plain('archive'), bz2: plain('archive'), xz: plain('archive'),
  tgz: plain('archive'), tbz2: plain('archive'), txz: plain('archive'), zst: plain('archive'), lz: plain('archive'), lzma: plain('archive'), lz4: plain('archive'), cab: plain('archive'), alz: plain('archive'), egg: plain('archive'),
  jar: packageOf(C.java), war: packageOf(C.java), ear: packageOf(C.java), whl: packageOf(C.py), gem: packageOf('#b81b1b'), crx: packageOf('#1a73e8'),
  apk: packageOf('#2e7d32'), aab: packageOf('#2e7d32'), deb: packageOf('#a80030'), rpm: packageOf('#b22222'),
  iso: plain('disk'), img: badge('#334155', 'IMG', '#cbd5e1'), vhd: plain('disk'), vhdx: plain('disk'), vmdk: plain('disk'), vdi: plain('disk'), qcow2: plain('disk'), dmg: plain('disk'), wim: plain('disk'), esd: plain('disk'),
  // ---- Apps / installers (run directly) ----
  exe: plain('exe'), com: plain('exe'), scr: plain('exe'), msi: plain('exe'), msix: plain('exe'), appx: plain('exe'),
  msixbundle: plain('exe'), appxbundle: plain('exe'), msu: plain('exe'), msp: plain('exe'), msc: plain('exe'), appref_ms: plain('exe'),
  // ---- System libraries / components ----
  dll: plain('syslib'), sys: plain('syslib'), ocx: plain('syslib'), drv: plain('syslib'), cpl: plain('syslib'), mui: plain('syslib'), efi: plain('syslib'),
  // ---- Certificates and keys ----
  pem: plain('cert'), crt: plain('cert'), cer: plain('cert'), der: plain('cert'), pfx: plain('cert'), p12: plain('cert'), p7b: plain('cert'), p7c: plain('cert'),
  key: badge('#6b4f12', 'KEY', '#fcd34d'), pub: badge('#6b4f12', 'PUB', '#fcd34d'), csr: plain('cert'), asc: plain('cert'), gpg: plain('cert'), sig: plain('cert'), ppk: plain('cert'), kdbx: plain('cert'), cat: badge('#6b4f12', 'CAT', '#fcd34d'),
  // ---- Fonts ----
  ttf: badge(C.font, 'Aa'), otf: badge(C.font, 'Aa'), ttc: badge(C.font, 'Aa'), fon: badge(C.font, 'Aa'), woff: badge(C.font, 'Aa'), woff2: badge(C.font, 'Aa'), eot: badge(C.font, 'Aa'),
  // ---- 3D models (model-lib viewer) ----
  glb: badge(C.model, '3D'), gltf: badge(C.model, '3D'), stl: badge(C.model, '3D'), obj: badge(C.muted, 'OBJ'), ply: badge(C.model, '3D'), fbx: badge(C.model, '3D'), '3mf': badge(C.model, '3D'),
  // ---- Databases (sqlite-lib viewer) ----
  db: badge(C.db, 'DB'), sqlite: badge(C.db, 'DB'), sqlite3: badge(C.db, 'DB'), db3: badge(C.db, 'DB'),
  mdb: badge('#a4373a', 'MDB'), accdb: badge('#a4373a', 'ACC'), mdf: badge('#a91d22', 'MDF'), ldf: badge('#a91d22', 'LDF'),
  // ---- Google Drive (desktop shortcut files) ----
  gdoc: badge('#1a73e8', 'G'), gsheet: badge('#0f9d58', 'G'), gslides: badge('#f4b400', 'G', DARK), gdraw: badge('#d93025', 'G'), gform: badge('#673ab7', 'G'), gsite: badge('#5f6368', 'G'),
  // ---- Shortcuts ----
  lnk: badge('#5b6470', 'LNK'), url: badge('#1572b6', 'URL'), webloc: badge('#1572b6', 'URL'),
};

/** Exact file names, lower case. */
const NAMES: Record<string, Spec> = {
  dockerfile: plain('container'), containerfile: plain('container'), '.dockerignore': plain('container'),
  'docker-compose.yml': plain('container'), 'docker-compose.yaml': plain('container'), 'compose.yml': plain('container'), 'compose.yaml': plain('container'),
  '.gitignore': plain('git'), '.gitattributes': plain('git'), '.gitmodules': plain('git'), '.gitkeep': plain('git'), '.mailmap': plain('git'),
  makefile: badge(C.build, 'MK'), gnumakefile: badge(C.build, 'MK'), 'cmakelists.txt': badge('#064f8c', 'CMK'),
  'package.json': badge('#cb3837', 'NPM'), 'package-lock.json': plain('lock'), 'pnpm-lock.yaml': plain('lock'), 'composer.lock': plain('lock'),
  'tsconfig.json': badge(C.ts, 'TSC'), 'jsconfig.json': badge(C.js, 'JSC', DARK),
  'cargo.toml': badge(C.rust, 'CRG'), 'go.mod': badge(C.go, 'MOD', '#0a2540'), 'go.sum': plain('lock'),
  'requirements.txt': badge(C.py, 'PIP'), 'pyproject.toml': badge(C.py, 'PYP'), 'pipfile': badge(C.py, 'PIP'),
  'global.json': badge(C.msbuild, 'NET'), 'nuget.config': plain('config'), 'directory.build.props': badge(C.msbuild, 'MSB'), 'directory.build.targets': badge(C.msbuild, 'MSB'), 'directory.packages.props': badge(C.msbuild, 'MSB'),
  '.editorconfig': plain('config'), '.npmrc': plain('config'), '.nvmrc': plain('config'), '.yarnrc': plain('config'), '.prettierrc': plain('config'),
  '.browserslistrc': plain('config'), '.eslintrc': plain('config'), '.babelrc': plain('config'), '.gitconfig': plain('config'),
  'thumbs.db': plain('syslib'), 'desktop.ini': plain('syslib'), '.ds_store': plain('syslib'),
};

/** Endings longer than one extension, checked before the extension. */
const ENDINGS: [string, Spec][] = [
  ['.d.ts', badge(C.ts, 'DTS')], ['.d.mts', badge(C.ts, 'DTS')], ['.d.cts', badge(C.ts, 'DTS')],
  ['.min.js', badge(C.js, 'MIN', DARK)], ['.min.css', badge('#1572b6', 'MIN')],
  ['.vcxproj.filters', badge(C.muted, 'FLT')], ['.csproj.user', plain('config')], ['.vcxproj.user', plain('config')], ['.vbproj.user', plain('config')], ['.fsproj.user', plain('config')],
  ['.tar.gz', plain('archive')], ['.tar.xz', plain('archive')], ['.tar.bz2', plain('archive')], ['.tar.zst', plain('archive')],
];

/** Starts of names: README.md, LICENSE.txt, .env.local, Dockerfile.dev, tsconfig.app.json. */
const STARTS: [RegExp, Spec][] = [
  [/^readme(\.|$)/, badge('#2563eb', 'i')],
  [/^(license|licence|copying)(\.|$|-)/, badge('#b45309', 'LIC')],
  [/^\.env(\.|$)/, badge(C.data, 'ENV')],
  [/^(dockerfile|containerfile)\./, plain('container')],
  [/^docker-compose\./, plain('container')],
  [/^tsconfig\..*json$/, badge(C.ts, 'TSC')],
  [/^\.eslintrc\./, plain('config')], [/^\.prettierrc\./, plain('config')], [/^\.babelrc\./, plain('config')],
  [/^appsettings(\..*)?\.json$/, plain('config')],
];

/** The extension the file list reports for `name`: after the last dot, none for ".gitignore". */
export function extensionOf(name: string): string | null {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : null;
}

/** The icon for a file, from its name when known, otherwise from the extension alone.
 *  `null` means the plain document icon. */
export function fileKind(name?: string | null, extension?: string | null): FileKind | null {
  const lower = name?.toLowerCase();
  if (lower) {
    const exact = NAMES[lower];
    if (exact) return exact;
    for (const [ending, spec] of ENDINGS) if (lower.endsWith(ending) && lower.length > ending.length) return spec;
    for (const [start, spec] of STARTS) if (start.test(lower)) return spec;
  }
  const ext = (extension ?? (lower ? extensionOf(lower) : null))?.toLowerCase().replace(/-/g, '_');
  return (ext && Object.prototype.hasOwnProperty.call(EXT, ext) ? EXT[ext] : null) ?? null;
}

/** Every mapping, for tests and the icon sheet. */
export const FILE_KIND_TABLES = { extensions: EXT, names: NAMES, endings: ENDINGS, starts: STARTS };
