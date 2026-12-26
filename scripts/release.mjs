// Installer builds: measured frontend, native build, and two NSIS packaging stages (full and in-app update).
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, mkdtempSync, unlinkSync, renameSync, rmSync, openSync, closeSync, appendFileSync } from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { publishInstaller, pruneArtifacts, updateInstallerName, writeChecksum } from "./release-artifacts.mjs";
import { snapshotOutput, preserveUnchangedOutput } from "./build-output-cache.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = join(ROOT, "app");
const CONF = join(APP, "src-tauri/tauri.conf.json");
const NSIS_DIR = join(APP, "src-tauri/target/release/bundle/nsis");
const OUT_DIR = join(ROOT, "release");
const CLI = join(APP, "node_modules/@tauri-apps/cli/tauri.js");

export function parseOptions(args) {
  const options = { open: true, version: undefined };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--fast") continue; // Legacy alias; all builds now use zlib.
    else if (args[i] === "--no-open") options.open = false;
    else if (args[i] === "--version") {
      options.version = args[++i];
      if (!/^\d+\.\d+\.\d+$/.test(options.version ?? "")) throw Error("버전은 X.Y.Z 형식이어야 합니다.");
    } else throw Error(`알 수 없는 옵션: ${args[i]}`);
  }
  return options;
}

export function selectInstaller(files, version, startedAt) {
  const matches = files.filter(f => f.name.includes(`_${version}_`) && /-setup\.exe$/i.test(f.name) && f.mtimeMs >= startedAt - 2000);
  if (matches.length !== 1) throw Error("이번 빌드의 설치파일을 정확히 식별하지 못했습니다. 이전 파일은 복사하지 않습니다.");
  return matches[0].name;
}

/**
 * The frontend folders of the library crates the app links. Each library's lib.rs calls `tauri::generate_context!()`
 * for its own standalone window, and in a release build that macro stops when the folder is missing (a clean
 * checkout, CI). The app never shows those pages, so an empty folder is enough.
 */
export function libraryDistDirs(cargoToml, appTauriDir) {
  const dirs = [];
  for (const [, path] of cargoToml.matchAll(/\bpath\s*=\s*"([^"]+)"/g)) {
    const crate = resolve(appTauriDir, path);
    const conf = join(crate, "tauri.conf.json");
    if (!existsSync(conf)) continue;
    const dist = JSON.parse(readFileSync(conf, "utf8")).build?.frontendDist;
    if (typeof dist === "string" && !/^[a-z]+:/i.test(dist)) dirs.push(resolve(crate, dist));
  }
  return dirs;
}

/** NSIS settings of both installers; only the update one replaces how WebView2 is delivered. */
export function bundleConfig({ update = false } = {}) {
  const windows = { nsis: { compression: "zlib" } };
  if (update) windows.webviewInstallMode = { type: "downloadBootstrapper" };
  return { build: { beforeBuildCommand: "" }, bundle: { windows } };
}

/** Bundles the same executable twice and leaves both installers in `nsisDir`. Tauri names both
 *  results `-setup.exe`, so the full one waits in `stagingDir` while the update one is built. */
export async function bundleInstallers({ nsisDir, stagingDir, version, bundle }) {
  async function build(update) {
    const startedAt = Date.now();
    await bundle(bundleConfig({ update }), update);
    const files = readdirSync(nsisDir).map(name => ({ name, mtimeMs: statSync(join(nsisDir, name)).mtimeMs }));
    return selectInstaller(files, version, startedAt);
  }
  const setup = await build(false);
  const update = updateInstallerName(setup);
  const setupPath = join(nsisDir, setup);
  const staged = join(stagingDir, setup);
  publishInstaller(setupPath, staged);
  // Removed so that the second selection can never pick up the first result.
  unlinkSync(setupPath);
  try {
    const built = await build(true);
    renameSync(join(nsisDir, built), join(nsisDir, update));
  } finally {
    publishInstaller(staged, setupPath);
  }
  // A small update installer is the whole point; an override that stopped applying must not ship.
  if (statSync(join(nsisDir, update)).size >= statSync(setupPath).size)
    throw Error("업데이트용 설치파일이 전체 설치파일보다 작지 않습니다. WebView2 설정을 확인하세요.");
  return { setup, update };
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const raw = readFileSync(CONF, "utf8");
  const current = JSON.parse(raw).version;
  console.log("tiles-explorer 설치파일 빌드 (릴리스 · zlib 압축)");
  let version = options.version;
  if (!version) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { version = (await rl.question(`배포 버전 [${current}]: `)).trim() || current; }
    finally { rl.close(); }
  }
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("버전은 X.Y.Z 형식이어야 합니다.");
  if (!existsSync(CLI)) throw Error(`필수 파일이 없습니다: ${CLI}`);
  mkdirSync(OUT_DIR, { recursive: true });
  const lockPath = join(OUT_DIR, ".build.lock");
  let lock;
  try { lock = openSync(lockPath, "wx"); }
  catch { throw Error(`다른 설치 빌드가 실행 중이거나 이전 빌드가 강제 종료되었습니다. 실행 중인 빌드가 없다면 ${lockPath} 파일을 제거하세요.`); }
  let temp;
  const logPath = join(OUT_DIR, "build.log");
  const reportPath = join(OUT_DIR, "build.json");
  const report = { version, compression: "zlib", startedAt: new Date().toISOString(), stages: [], success: false };
  const totalStart = performance.now();
  async function stage(name, command, args) {
    console.log(`\n=== ${name} ===`);
    appendFileSync(logPath, `\n=== ${name} ===\n`);
    const start = performance.now();
    let code = null;
    try {
      code = await new Promise((resolveCode, reject) => {
        const child = spawn(command, args, { cwd: APP, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        child.stdout.on("data", data => { process.stdout.write(data); appendFileSync(logPath, data); });
        child.stderr.on("data", data => { process.stderr.write(data); appendFileSync(logPath, data); });
        child.on("error", reject);
        child.on("close", resolveCode);
      });
      if (code !== 0) throw Error(`${name} 실패 (종료코드 ${code}). 로그: ${logPath}`);
    } finally {
      const seconds = Math.round((performance.now() - start) / 100) / 10;
      report.stages.push({ name, seconds, exitCode: code });
      console.log(`\n${name}: ${seconds}초`);
    }
  }
  try {
    writeFileSync(logPath, "");
    // Do not touch the watched configuration when the version is unchanged.
    if (version !== current) writeFileSync(CONF, raw.replace(/("version"\s*:\s*")[^"]+(")/, (_, before, after) => before + version + after));
    temp = mkdtempSync(join(tmpdir(), "tiles-installer-"));
    const configPath = join(temp, "override.json");
    // Keep native-build configuration stable for Cargo cache reuse.
    // TAURI_CONFIG changes can invalidate Cargo's cached build scripts.
    writeFileSync(configPath, JSON.stringify({ build: { beforeBuildCommand: "" } }));
    await stage("제3자 고지 확인", process.execPath, [join(ROOT, "scripts/third-party-licenses.mjs"), "--check"]);
    const dist = join(APP, "dist");
    const previousOutput = snapshotOutput(dist);
    await stage("프런트엔드 검사·빌드", process.env.ComSpec || "cmd.exe", ["/d", "/c", "npm.cmd run build"]);
    report.frontendUnchanged = preserveUnchangedOutput(dist, previousOutput);
    if (report.frontendUnchanged) console.log("프런트엔드 결과 동일: 기존 수정 시각을 보존해 불필요한 Rust 재빌드를 방지합니다.");
    for (const dir of libraryDistDirs(readFileSync(join(APP, "src-tauri/Cargo.toml"), "utf8"), join(APP, "src-tauri"))) {
      if (existsSync(dir)) continue;
      mkdirSync(dir, { recursive: true });
      console.log(`라이브러리 단독 화면 폴더가 없어 빈 폴더를 만들었습니다(앱은 쓰지 않음): ${dir}`);
    }
    await stage("Rust 릴리스 빌드", process.execPath, [CLI, "build", "--no-bundle", "--ci", "--config", configPath]);
    const { setup, update } = await bundleInstallers({
      nsisDir: NSIS_DIR, stagingDir: temp, version,
      bundle: async (config, isUpdate) => {
        writeFileSync(configPath, JSON.stringify(config));
        await stage(isUpdate ? "NSIS 업데이트용 설치파일 생성" : "NSIS 설치파일 생성", process.execPath, [CLI, "bundle", "--bundles", "nsis", "--ci", "--config", configPath]);
      },
    });
    // Published only after both builds succeeded, so release/ never mixes two builds.
    const publish = name => {
      const installer = join(OUT_DIR, name);
      publishInstaller(join(NSIS_DIR, name), installer);
      const sha256 = writeChecksum(installer);
      const sizeMiB = Math.round(statSync(installer).size / 1024 / 1024 * 10) / 10;
      console.log(`\n완료: ${installer} (${sizeMiB} MiB)\nSHA-256: ${sha256}`);
      return { installer, sha256, sizeMiB };
    };
    Object.assign(report, publish(setup));
    report.update = publish(update);
    report.success = true;
    if (options.open) {
      const explorer = spawn("explorer.exe", [OUT_DIR], { detached: true, stdio: "ignore" });
      explorer.on("error", error => console.warn(`폴더 열기 실패: ${error.message}`));
      explorer.unref();
    }
  } finally {
    report.totalSeconds = Math.round((performance.now() - totalStart) / 100) / 10;
    try {
      writeFileSync(reportPath, JSON.stringify(report, null, 2));
      if (report.success) {
        const names = [report.installer, report.update.installer].map(path => basename(path));
        pruneArtifacts(OUT_DIR, names);
        pruneArtifacts(NSIS_DIR, names);
      }
    } finally {
      console.log(`\n총 ${report.totalSeconds}초. 시간 기록: ${reportPath}`);
      closeSync(lock);
      unlinkSync(lockPath);
      // Our own mkdtemp folder: the override and the staged full installer.
      if (temp) rmSync(temp, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(`\n[실패] ${error.message}`); process.exitCode = 1; });
}
