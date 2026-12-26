// Development PC only: put the freshly built app in place of the installed one and start it again.
// No installer — the install folder holds just the executable, so swapping it is enough.
// Tabs and panes come back on start; open terminal sessions do not survive.
//
//   npm run update:local              build, then replace + restart the installed app
//   npm run update:local -- --no-build   use the executable already in target/release
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = join(ROOT, "app");
const EXE_NAME = "tiles-explorer.exe";
const BUILT = join(APP, "src-tauri/target/release", EXE_NAME);
const CLI = join(APP, "node_modules/@tauri-apps/cli/tauri.js");
const pause = ms => new Promise(done => setTimeout(done, ms));

export function parseOptions(args, env = process.env) {
  const options = { build: true, dir: env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "tiles-explorer") : "", launch: "auto" };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--no-build") options.build = false;
    else if (args[i] === "--launch") options.launch = "always";
    else if (args[i] === "--no-launch") options.launch = "never";
    else if (args[i] === "--dir" && args[i + 1]) options.dir = resolve(args[++i]);
    else throw Error(`알 수 없는 옵션: ${args[i]}`);
  }
  if (!options.dir) throw Error("설치 폴더를 알 수 없습니다. --dir 로 지정하세요.");
  return options;
}

/** Only the installed copy is touched — test instances started from target/release are someone else's. */
export function installedProcessIds(processes, installedExe) {
  const wanted = installedExe.replace(/\//g, "\\").toLowerCase();
  return processes.filter(item => (item.path ?? "").replace(/\//g, "\\").toLowerCase() === wanted).map(item => item.id);
}

/** The forced stop ends the app's own process only. With /T it also ended every program opened from
 *  the app (a PowerPoint file opened from a folder pane), losing unsaved work there. The document
 *  viewers are the same installed executable, so they are stopped by their own id. */
export function forceStopArgs(id) {
  return ["/PID", String(id), "/F"];
}

/** The app's own helpers end with it (WebView2, the terminal's console hosts); the rest are programs
 *  the user opened from the app. */
const HELPERS = new Set(["msedgewebview2.exe", "conhost.exe", "openconsole.exe"]);
export function openedPrograms(children) {
  return children.filter(child => !HELPERS.has(child.name.toLowerCase()));
}

/** Programs started from the given processes, as "id|name" pairs. */
function childProcesses(parentIds) {
  if (!parentIds.length) return [];
  const filter = parentIds.map(id => `ParentProcessId=${Number(id)}`).join(" OR ");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-Command",
    `Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { "$($_.ProcessId)|$($_.Name)" }`], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) return [];
  return result.stdout.split(/\r?\n/).filter(Boolean).map(line => { const at = line.indexOf("|"); return { id: Number(line.slice(0, at)), name: line.slice(at + 1) }; });
}

function runningProcesses() {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='${EXE_NAME}'" | ForEach-Object { "$($_.ProcessId)|$($_.ExecutablePath)" }`], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw Error(`실행 중인 프로세스를 확인하지 못했습니다: ${result.stderr}`);
  return result.stdout.split(/\r?\n/).filter(Boolean).map(line => { const at = line.indexOf("|"); return { id: Number(line.slice(0, at)), path: line.slice(at + 1) }; });
}
/** Signal 0 only asks whether the process is there: ESRCH means it is gone. EPERM (the app runs as
 *  administrator) means it is still running — counted as gone, the waits were skipped and the copy
 *  over its locked executable failed with a misleading message. */
export function isRunning(id, kill = (pid, signal) => process.kill(pid, signal)) {
  try { kill(id, 0); return true; } catch (error) { return error?.code !== "ESRCH"; }
}
const alive = id => isRunning(id);

/** The file stays locked for a moment after the process using it is gone. */
async function replace(source, target, label) {
  for (let attempt = 1; ; attempt++) {
    try { copyFileSync(source, target); return; }
    catch (error) { if (attempt === 30) throw Error(`${label}을(를) 바꾸지 못했습니다: ${error.message}`); await pause(200); }
  }
}

function build() {
  // One retry: the build sometimes fails on a file another process still holds ("file in use", os error 32).
  for (let attempt = 1; ; attempt++) {
    const result = spawnSync(process.execPath, [CLI, "build", "--no-bundle"], { cwd: APP, stdio: "inherit", windowsHide: true });
    if (result.status === 0) return;
    if (attempt === 2) throw Error(`빌드 실패 (종료코드 ${result.status})`);
    console.log("\n빌드 실패 — 한 번 다시 시도합니다.");
  }
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const installed = join(options.dir, EXE_NAME);
  if (!existsSync(installed)) throw Error(`설치된 앱이 없습니다: ${installed} (먼저 설치 파일로 한 번 설치하세요)`);
  if (options.build) build();
  if (!existsSync(BUILT)) throw Error(`빌드 결과가 없습니다: ${BUILT}`);

  const ids = installedProcessIds(runningProcesses(), installed);
  const wasRunning = ids.length > 0;
  if (wasRunning) {
    const children = openedPrograms(childProcesses(ids).filter(child => !ids.includes(child.id)));
    // Ask the window to close first so the app can finish what it is saving; a confirmation dialog
    // (open terminals) or a hang ends in a forced stop after a short wait.
    for (const id of ids) spawnSync("taskkill.exe", ["/PID", String(id)], { windowsHide: true });
    for (let i = 0; i < 30 && ids.some(alive); i++) await pause(100);
    for (const id of ids.filter(alive)) spawnSync("taskkill.exe", forceStopArgs(id), { windowsHide: true });
    for (let i = 0; i < 50 && ids.some(alive); i++) await pause(100);
    if (ids.some(alive)) throw Error("설치된 앱을 종료하지 못했습니다.");
    // Shells of the app's terminals end a moment after their console closes.
    for (let i = 0; i < 20 && children.some(child => alive(child.id)); i++) await pause(100);
    const left = children.filter(child => alive(child.id));
    if (left.length) console.log(`앱에서 연 프로그램은 그대로 둡니다: ${left.map(child => `${child.name}(${child.id})`).join(", ")}`);
  }
  await replace(BUILT, installed, "실행 파일");
  const size = (statSync(installed).size / 1024 / 1024).toFixed(1);
  console.log(`적용: ${installed} (${size} MiB)`);
  if (options.launch === "always" || (options.launch === "auto" && wasRunning)) {
    // Started from an elevated shell the app would run elevated as well: files can no longer be dragged in
    // from Explorer and its terminals run as administrator. Explorer starts it with the user's normal rights.
    const elevated = spawnSync("net.exe", ["session"], { stdio: "ignore", windowsHide: true }).status === 0;
    if (elevated) spawn("explorer.exe", [installed], { detached: true, stdio: "ignore" }).unref();
    else spawn(installed, [], { cwd: options.dir, detached: true, stdio: "ignore" }).unref();
    console.log(elevated ? "앱을 일반 권한으로 다시 실행했습니다." : "앱을 다시 실행했습니다.");
  } else console.log(wasRunning ? "앱은 다시 실행하지 않았습니다." : "앱이 실행 중이 아니어서 실행하지 않았습니다.");
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(`\n[실패] ${error.message}`); process.exitCode = 1; });
}
