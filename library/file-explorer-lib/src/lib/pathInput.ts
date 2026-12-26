/** 주소창에 입력한 경로 해석 — `%USERPROFILE%` 같은 환경 변수 확장. */

/** `%NAME%` 를 vars 의 값으로 바꾼다(대소문자 무시). 모르는 변수가 있으면
 *  그 이름을 `unknown` 으로 돌려준다. `%%` 같은 빈 이름은 그대로 둔다. */
export function expandEnvVars(raw: string, vars: Record<string, string | undefined>):
  { path: string; unknown: string | null } {
  const lookup = new Map(Object.entries(vars).map(([key, value]) => [key.toUpperCase(), value]));
  let unknown: string | null = null;
  const path = raw.replace(/%([^%\\/:*?"<>|]+)%/g, (whole, name: string) => {
    const value = lookup.get(name.toUpperCase());
    if (value) return value.replace(/[\\/]+$/, '');
    unknown ??= name;
    return whole;
  });
  return { path, unknown };
}

/** 이 앱이 열 수 있는 절대 경로인지: `C:\...`, `C:`(드라이브), `\\server...`(UNC). */
export function isNavigablePath(path: string): boolean {
  return /^[a-z]:(?:[\\/]|$)/i.test(path) || /^\\\\[^\\/]+/.test(path);
}

/** `\\server` 처럼 공유 이름이 없는 UNC 서버 루트. read_dir 로는 확인할 수 없다. */
export function isUncServerRoot(path: string): boolean {
  return /^\\\\[^\\/]+[\\/]?$/.test(path);
}

let envCache: Promise<Record<string, string>> | null = null;

/** Tauri path API 로 알 수 있는 Windows 사용자 환경 변수. 새 Rust 명령 없이
 *  core:path 권한만 쓴다. 실패한 항목은 빠진다. */
export function knownEnvVars(): Promise<Record<string, string>> {
  envCache ??= (async () => {
    const api = await import('@tauri-apps/api/path');
    const pick = async (read: () => Promise<string>) => { try { return await read(); } catch { return undefined; } };
    const [home, data, localData, temp] = await Promise.all([
      pick(api.homeDir), pick(api.dataDir), pick(api.localDataDir), pick(api.tempDir),
    ]);
    const vars: Record<string, string> = {};
    const set = (names: string[], value: string | undefined) => { if (value) for (const name of names) vars[name] = value.replace(/[\\/]+$/, ''); };
    set(['USERPROFILE', 'HOME'], home);
    set(['APPDATA'], data);
    set(['LOCALAPPDATA'], localData);
    set(['TEMP', 'TMP'], temp);
    const drive = home?.match(/^[a-z]:/i)?.[0];
    if (drive) { set(['HOMEDRIVE'], drive); set(['HOMEPATH'], home!.slice(drive.length)); }
    return vars;
  })().catch(() => ({}));
  return envCache;
}
