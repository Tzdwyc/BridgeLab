import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { buildInputs, buildPath, evidence, hash, inventory, root, version, writeJSON } from './release-v500.mjs';

const generation = process.argv[2] ?? 'v001';
assert(/^v\d{3}$/.test(generation), 'Supply a build generation such as v001');
const relative = buildPath(generation);
const output = path.join(root, relative);
assert(!fs.existsSync(output), 'Preserve existing build generation');
const inputs = buildInputs();
const check = spawnSync(process.execPath, [path.join(root, 'scripts/check-v500.mjs'), generation], { cwd: root, stdio: 'inherit', windowsHide: true });
if (check.error) throw check.error;
assert.equal(check.status, 0, 'Source check failed');

fs.mkdirSync(output, { recursive: true });
const require = createRequire(path.join(root, 'package.json'));
const { build } = await import(pathToFileURL(require.resolve('vite')).href);
await build({
  root,
  configLoader: 'runner',
  cacheDir: path.join(output, 'cache'),
  build: { outDir: path.join(output, 'dist'), emptyOutDir: false, manifest: true },
});
assert.deepEqual(buildInputs(), inputs, 'Build inputs changed while compiling');
const distFiles = inventory(relative + '/dist');
for (const [name, digest] of Object.entries(inventory('public'))) assert.equal(distFiles[name], digest, 'Public resource drift: ' + name);
const workers = Object.keys(distFiles).filter(name => /play-advisor-worker-.*\.js$/.test(name));
assert.equal(workers.length, 1);
const playWorker = workers[0];
assert(fs.readFileSync(path.join(output, 'dist', playWorker), 'utf8').includes('nt-executable-core-v7'));
const biddingWorkers = Object.keys(distFiles).filter(name => /bidding-advisor-worker-.*\.js$/.test(name));
assert.equal(biddingWorkers.length, 1, 'Bidding advisor worker must be bundled independently');
const [biddingWorker] = biddingWorkers;
const html = fs.readFileSync(path.join(output, 'dist/index.html'), 'utf8');
const mainBundles = [...new Set([...html.matchAll(/assets\/index-[^"']+\.js/g)].map(match => match[0]))];
assert.equal(mainBundles.length, 1);
assert(html.includes(version));
const mainBundle = mainBundles[0];
writeJSON(relative + '/BUILD.json', {
  version,
  status: 'passed',
  generation,
  distFiles,
  mainBundle,
  mainSHA256: distFiles[mainBundle],
  biddingWorker,
  biddingWorkerSHA256: distFiles[biddingWorker],
  playWorker,
  playWorkerSHA256: distFiles[playWorker],
  inputs,
  typecheckSHA256: hash(evidence + '/TYPECHECK-' + generation + '.json'),
});
console.log(JSON.stringify({ status: 'passed', generation, dist: path.join(output, 'dist'), mainBundle, mainSHA256: distFiles[mainBundle] }));
