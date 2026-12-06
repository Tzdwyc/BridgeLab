// Bundle this candidate only. Changed-file semantic checking is a separate receipt.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {build} from 'vite';
import {requireReviewedIntegration} from './guard-v365-integration.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const evidence = path.join(root, 'artifacts/v365-long-suit-entry');
const receipt = path.join(evidence, 'DESKTOP_BUILD.json');
const integration = requireReviewedIntegration();
const sha = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const files = folder => fs.readdirSync(folder, {withFileTypes: true}).flatMap(e => {
  const p = path.join(folder, e.name);
  return e.isDirectory() ? files(p) : e.isFile() ? [p] : [];
});
const rel = p => path.relative(root, p).split(path.sep).join('/');
if (fs.existsSync(receipt) || fs.existsSync(path.join(root, 'dist'))) throw Error('Preserve existing candidate build');
const types = JSON.parse(fs.readFileSync(path.join(evidence, 'CHANGED_TYPECHECK.json'), 'utf8'));
if (types.status !== 'passed' || types.fullProgramCheckRun !== false) throw Error('Changed-file semantic receipt required');
if (types.plannerIntegrationSHA256 !== integration.receiptSHA256) throw Error('Typecheck integration binding stale');
for (const [name, hash] of Object.entries(types.sourceSHA256)) if (sha(path.join(root, name)) !== hash) throw Error('Typecheck stale: ' + name);
const sourceBefore = Object.fromEntries(files(path.join(root, 'src')).map(p => [rel(p), sha(p)]));
const publicBefore = Object.fromEntries(files(path.join(root, 'public')).map(p => [rel(p), sha(p)]));
const prepared = fs.readFileSync(path.join(root, 'node_modules/bridge-dds/dist/lib/dds.js'), 'utf8')
  .replace('return moduleRtn;', 'Module.getHeapBytes = () => wasmMemory.buffer.byteLength;\n  return moduleRtn;');
if (fs.readFileSync(path.join(root, 'src/analysis/vendor/dds.mjs'), 'utf8') !== prepared) throw Error('Existing DDS loader differs; review without rewriting source');
const started = performance.now();
process.chdir(root);
// Runner avoids writing temporary configuration into shared node_modules.
await build({root, configLoader: 'runner', cacheDir: path.join(evidence, 'vite-cache'),
  build: {emptyOutDir: false, manifest: true}});
for (const [name, hash] of Object.entries({...sourceBefore, ...publicBefore})) {
  if (sha(path.join(root, name)) !== hash) throw Error('Build changed protected candidate source: ' + name);
}
const dist = files(path.join(root, 'dist'));
const publicHashesEqual = Object.entries(publicBefore).every(([name, hash]) => sha(path.join(root, 'dist', name.slice(7))) === hash);
const workers = dist.filter(p => /^play-advisor-worker-.*\.js$/.test(path.basename(p)));
if (workers.length !== 1) throw Error('Expected exactly one bundled play advisor worker');
const workerText = fs.readFileSync(workers[0], 'utf8');
const checks = {sourceUnchanged: true, allPublicHashesEqual: publicHashesEqual,
  bundledPublicPlanner: ['public-planning-runtime-v1', 'formal-reproved-with-complete-certificate',
    'single-side-card-trump-endplay', 'trusted-continuation'].every(s => workerText.includes(s)),
  bundledLongSuitPlanner: integration.bundledWorkerMarkers.every(s => workerText.includes(s)),
  noNodeImportsInPlayWorker: !/(?:from\s*|import\s*\()\s*['"]node:/.test(workerText),
  versionInIndex: fs.readFileSync(path.join(root, 'dist/index.html'), 'utf8').includes('3.6.5')};
if (Object.values(checks).some(value => !value)) throw Error('Candidate bundle check failed: ' + JSON.stringify(checks));
const report = {version: '3.6.5', status: 'passed', accepted: false,
  scope: 'Vite bundle and static bundled-worker/public-asset checks; no browser or strength acceptance',
  elapsedMs: performance.now() - started, checks,
  changedTypecheckSHA256: sha(path.join(evidence, 'CHANGED_TYPECHECK.json')),
  plannerIntegrationSHA256: integration.receiptSHA256,
  sourceSHA256: sourceBefore, publicSHA256: publicBefore,
  playWorker: {path: rel(workers[0]), sha256: sha(workers[0]), bytes: fs.statSync(workers[0]).size},
  modelSHA256: Object.fromEntries(Object.entries(publicBefore).filter(([p]) => p.startsWith('public/models/'))),
  distFiles: Object.fromEntries(dist.map(p => [rel(p), sha(p)]))};
fs.writeFileSync(receipt, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
console.log(JSON.stringify({status: report.status, accepted: false, playWorker: report.playWorker, receipt}));
