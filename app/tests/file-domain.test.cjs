const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

function loadShared(name) {
  const file = path.resolve(__dirname, `../../library/file-domain/${name}.ts`);
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  new Function("exports", "module", code)(module.exports, module);
  return module.exports;
}

const paths = loadShared("path");
const formats = loadShared("formats");

test("Windows file matching accepts dialog, native and tree path spellings", () => {
  assert.equal(paths.sameWindowsPath("C:/Photos/PHOTO.JPG", "c:\\photos\\photo.jpg"), true);
  assert.equal(paths.sameWindowsPath("C:/Photos/", "c:\\photos"), true);
  assert.equal(paths.sameWindowsPath("C:/", "c:\\"), true);
  assert.equal(paths.sameWindowsPath("//Server/Share/", "\\\\server\\share"), true);
  assert.equal(paths.sameWindowsPath("//server/share", "/server/share"), false);
  assert.equal(paths.sameWindowsPath("C:/Photos/a.jpg", "C:/Photos/b.jpg"), false);
});

test("Explorer image thumbnails use the native JPEG cache for photo formats", () => {
  for (const ext of ["heic", "heif", "tiff", "tif"]) {
    assert.equal(formats.IMAGE_EXTS.has(ext), true);
    assert.equal(formats.EXPLORER_THUMBNAIL_EXTS.has(ext), true);
  }
  for (const ext of formats.EXPLORER_THUMBNAIL_EXTS) {
    assert.equal(formats.IMAGE_EXTS.has(ext), true);
  }
  assert.equal(formats.EXPLORER_THUMBNAIL_EXTS.has("svg"), true);
});

test("Shared media lists preserve ambiguous formats for native probing", () => {
  assert.equal(formats.VIDEO_EXTS.has("ts"), true);
  assert.equal(formats.VIDEO_EXTS.has("ogg"), true);
  assert.equal(formats.AUDIO_EXTS.has("ogg"), true);
});

// Prevent a viewer admitting files that the native sibling list drops (or vice versa).
test("Frontend and native media admission lists agree", () => {
  const rust = fs.readFileSync(path.resolve(__dirname, "../../library/media-core/src/formats.rs"), "utf8");
  for (const name of ["IMAGE_EXTENSIONS", "VIDEO_EXTENSIONS"]) {
    const declaration = rust.match(new RegExp(`pub const ${name}: [^=]+=[\\s]*&\\[([\\s\\S]*?)\\];`));
    assert.ok(declaration, `Native ${name} declaration exists`);
    const nativeExtensions = [...declaration[1].matchAll(/"([^"\\]+)"/g)].map(match => match[1]);
    assert.deepEqual(nativeExtensions, [...formats[name]], name);
  }
});
