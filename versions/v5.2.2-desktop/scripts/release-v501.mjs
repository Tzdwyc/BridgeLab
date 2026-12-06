import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const version = '5.0.1';
export const evidence = 'artifacts/v501-model-settings';
export const baselinePath = evidence + '/BASELINE_FILES.json';
export const priorFreezePath = evidence + '/SOURCE_BASELINE_V500.json';
export const receipt = evidence + '/FINAL_SOURCE_FREEZE.json';
export const buildPath = generation => evidence + '/builds/' + generation;
export const hash = relative => createHash('sha256').update(fs.readFileSync(path.join(root, relative))).digest('hex');
export const readJSON = relative => JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
export const writeJSON = (relative, data) => fs.writeFileSync(path.join(root, relative), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });

export function inventory(directory, prefix = '') {
  const files = {};
  for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) continue;
    const relative = prefix + entry.name;
    const location = directory + '/' + entry.name;
    if (entry.isDirectory()) Object.assign(files, inventory(location, relative + '/'));
    else if (entry.isFile()) files[relative] = hash(location);
    else throw Error('Unexpected link: ' + location);
  }
  return files;
}

export function sourceInventory() {
  const files = {};
  for (const directory of ['src', 'public', 'scripts', 'tests', 'vendor', 'docs']) {
    Object.assign(files, inventory(directory, directory + '/'));
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile()) files[entry.name] = hash(entry.name);
  }
  return files;
}

export function buildInputs() {
  const files = {};
  for (const directory of ['src', 'public', 'vendor']) {
    Object.assign(files, inventory(directory, directory + '/'));
  }
  for (const name of [
    'index.html', 'vite.config.ts', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json',
    'scripts/build-v501.mjs', 'scripts/check-v501.mjs', 'scripts/release-v501.mjs', baselinePath, priorFreezePath,
    'scripts/model-api.mjs', 'scripts/model-api.d.mts', 'scripts/model-windows-store.mjs',
    'scripts/model-proxy.mjs', 'scripts/model-system-proxy.ps1',
    'scripts/model-dpapi.ps1', 'scripts/serve.mjs', 'scripts/start-desktop.mjs',
    'tests/model-api.test.mjs',
  ]) files[name] = hash(name);
  return files;
}
