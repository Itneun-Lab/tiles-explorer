import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const installer = /^tiles-explorer_\d+\.\d+\.\d+_(?:x64|arm64|x86)(?:-fast)?-(?:setup|update)\.exe$/i;
const checksum = /\.sha256$/i;
const oldLog = /^build-(?:fast|release)-\d{4}-\d{2}-\d{2}T[\dTZ-]+\.(?:log|json)$/;

/** The in-app updater's file for a full installer: the same name ending in `-update.exe` instead of `-setup.exe`. */
export function updateInstallerName(setupName) {
  if (!installer.test(setupName) || !/-setup\.exe$/i.test(setupName)) throw Error('잘못된 설치파일 이름입니다.');
  return setupName.replace(/-setup\.exe$/i, '-update.exe');
}

/** `keep` is one installer name, or every installer of the build being kept. */
export function obsoleteArtifactNames(names, keep) {
  const kept = [keep].flat();
  if (!kept.length || kept.some(name => !installer.test(name) || basename(name) !== name || !names.includes(name)))
    throw Error('최신 설치파일을 확인하지 못해 이전 파일을 정리하지 않습니다.');
  return names.filter(name => {
    const target = name.replace(checksum, '');
    return (installer.test(target) && !kept.includes(target)) || oldLog.test(name);
  });
}

export function pruneArtifacts(directory, keep) {
  const expected = resolve(directory), actual = realpathSync(directory);
  const compare = value => process.platform === 'win32' ? value.toLowerCase() : value;
  if (compare(expected) !== compare(actual)) throw Error('연결된 외부 폴더는 자동 정리하지 않습니다.');
  const names = readdirSync(actual);
  const obsolete = obsoleteArtifactNames(names, keep);
  for (const name of [keep].flat())
    if (!lstatSync(join(actual, name)).isFile()) throw Error('최신 설치파일이 일반 파일이 아닙니다.');
  const removed = [];
  for (const name of obsolete) {
    const target = join(actual, name);
    // Never recurse or follow links. Unknown files and build.lock are retained.
    if (!lstatSync(target).isFile()) continue;
    unlinkSync(target); removed.push(name);
  }
  return removed;
}

export function publishInstaller(source, destination) {
  if (!installer.test(basename(destination))) throw Error('잘못된 설치파일 이름입니다.');
  const pending = `${destination}.pending`;
  try {
    copyFileSync(source, pending);
    renameSync(pending, destination);
  } finally {
    if (existsSync(pending)) unlinkSync(pending);
  }
}

/** Writes `<installer>.sha256` in the sha256sum format that the in-app updater compares against. */
export function writeChecksum(file) {
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
  writeFileSync(`${file}.sha256`, `${hash}  ${basename(file)}\n`);
  return hash;
}
