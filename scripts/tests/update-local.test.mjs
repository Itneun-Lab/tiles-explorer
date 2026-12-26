import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { parseOptions, installedProcessIds, forceStopArgs, openedPrograms, isRunning } from "../update-local.mjs";

test("the installed app is found under the user's local app data unless a folder is given", () => {
  const env = { LOCALAPPDATA: String.raw`C:\Users\qa\AppData\Local` };
  assert.deepEqual(parseOptions([], env), { build: true, dir: join(env.LOCALAPPDATA, "tiles-explorer"), launch: "auto" });
  assert.deepEqual(parseOptions(["--no-build", "--no-launch", "--dir", "X:/apps/tiles"], env), { build: false, dir: resolve("X:/apps/tiles"), launch: "never" });
  assert.equal(parseOptions(["--launch"], env).launch, "always");
  assert.throws(() => parseOptions(["--fast"], env), /알 수 없는 옵션/);
  assert.throws(() => parseOptions([], {}), /설치 폴더/);
});

test("only the installed copy is stopped, never a test instance running from the build folder", () => {
  const installed = String.raw`C:\Users\qa\AppData\Local\tiles-explorer\tiles-explorer.exe`;
  const processes = [
    { id: 11, path: String.raw`c:\users\QA\appdata\local\tiles-explorer\TILES-EXPLORER.exe` },
    { id: 22, path: String.raw`D:\github\tauri-lab\app\src-tauri\target\release\tiles-explorer.exe` },
    { id: 33, path: "" },
    { id: 44, path: "C:/Users/qa/AppData/Local/tiles-explorer/tiles-explorer.exe" },
  ];
  assert.deepEqual(installedProcessIds(processes, installed), [11, 44]);
});

test("a forced stop ends the app only, never the programs the user opened from it", () => {
  assert.deepEqual(forceStopArgs(4321), ["/PID", "4321", "/F"]);
});

test("only a process that is gone counts as stopped, not one this script may not signal", () => {
  const failing = code => () => { throw Object.assign(Error(code), { code }); };
  assert.equal(isRunning(1, () => true), true);
  // Windows: ESRCH for an id with no process, EPERM for an app running as administrator.
  assert.equal(isRunning(1, failing("ESRCH")), false);
  assert.equal(isRunning(1, failing("EPERM")), true);
  assert.equal(isRunning(999999), false, "a real id with no process");
  assert.equal(isRunning(4), true, "the Windows System process: running, but this script may not signal it");
});

test("the notice about programs left open skips the app's own WebView2 and console helpers", () => {
  const children = [
    { id: 1, name: "msedgewebview2.exe" }, { id: 2, name: "conhost.exe" }, { id: 3, name: "OpenConsole.exe" },
    { id: 4, name: "cmd.exe" }, { id: 5, name: "Bandizip.exe" }, { id: 6, name: "POWERPNT.EXE" },
  ];
  assert.deepEqual(openedPrograms(children).map(child => child.id), [4, 5, 6]);
});
