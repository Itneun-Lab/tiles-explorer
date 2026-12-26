import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

/** Snapshot the complete output, not just the entry point or source timestamps. */
export function snapshotOutput(directory) {
  if (!existsSync(directory)) return null;
  const files = new Map();
  function visit(relative = '') {
    for (const entry of readdirSync(join(directory, relative), { withFileTypes: true })) {
      const name = join(relative, entry.name);
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) {
        const path = join(directory, name);
        const stat = statSync(path);
        files.set(name, {
          hash: createHash('sha256').update(readFileSync(path)).digest('hex'),
          atime: stat.atimeMs / 1000, mtime: stat.mtimeMs / 1000,
        });
      } else throw Error(`Unsupported build output entry: ${name}`);
    }
  }
  visit();
  return files;
}

/** Any added, removed or changed file keeps the entire new output invalidated. */
export function preserveUnchangedOutput(directory, before) {
  const after = snapshotOutput(directory);
  if (!before || !after || before.size === 0 || before.size !== after.size) return false;
  for (const [name, file] of after) {
    if (before.get(name)?.hash !== file.hash) return false;
  }
  for (const [name, file] of before) utimesSync(join(directory, name), file.atime, file.mtime);
  return true;
}
