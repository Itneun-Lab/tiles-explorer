import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Read the existing file: composition contract, in dependency-first order. */
export function localPackages(appDir = resolve(repositoryRoot, 'app')) {
  const packages = new Map();
  const visiting = new Set();
  function visit(directory) {
    if (visiting.has(directory)) throw new Error(`Circular file dependency: ${directory}`);
    visiting.add(directory);
    const manifest = JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8'));
    for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
      if (!spec.startsWith('file:')) continue;
      const dir = resolve(directory, spec.slice(5));
      if (packages.has(name)) {
        if (packages.get(name).directory !== dir) throw new Error(`Conflicting local package: ${name}`);
        continue;
      }
      const dependency = visit(dir);
      if (dependency.name !== name) throw new Error(`Package name mismatch: ${name} at ${dir}`);
      packages.set(name, { name, directory: dir, manifest: dependency });
    }
    visiting.delete(directory);
    return manifest;
  }
  visit(appDir);
  return [...packages.values()];
}

export function localAliases(packages = localPackages()) {
  const aliases = [];
  for (const { name, directory, manifest } of packages) {
    const exports = manifest.exports ?? { '.': manifest.main };
    for (const [key, target] of Object.entries(typeof exports === 'string' ? { '.': exports } : exports)) {
      if ((key !== '.' && !key.startsWith('./')) || key.includes('*') || typeof target !== 'string') {
        throw new Error(`Unsupported local export: ${name} ${key}; declare an explicit source export`);
      }
      const replacement = resolve(directory, target);
      const within = relative(directory, replacement);
      if (within.startsWith('..') || isAbsolute(within) || !existsSync(replacement)) {
        throw new Error(`Missing or invalid local export: ${name} ${key} -> ${replacement}`);
      }
      aliases.push({ find: name + (key === '.' ? '' : key.slice(1)), replacement });
    }
  }
  // Vite applies prefix matches: subpath exports must precede the root export.
  return aliases.sort((a, b) => b.find.length - a.find.length || a.find.localeCompare(b.find));
}
