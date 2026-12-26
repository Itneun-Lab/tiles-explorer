import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { localPackages, repositoryRoot } from './local-packages.mjs';

const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run this script with npm run setup.');
for (const directory of [...localPackages().map(p => p.directory), resolve(repositoryRoot, 'app')]) {
  console.log(`Installing locked dependencies: ${directory}`);
  const result = spawnSync(process.execPath, [npm, 'ci'], { cwd: directory, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
