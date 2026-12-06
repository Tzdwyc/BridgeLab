import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { baselinePath, evidence, hash, priorFreezePath, readJSON, root, sourceInventory, version, writeJSON } from './release-v511.mjs';

const require = createRequire(path.join(root, 'package.json'));
const ts = require('typescript');
const baseline = readJSON(priorFreezePath);
assert.equal(baseline.version, '5.1.0');
assert.equal(baseline.status, 'passed');
assert.equal(hash(priorFreezePath), '3307c1aa8daaa7513ab6131487efddda51f0cf1cc5d66e0d0510f730987965be');
assert.equal(readJSON(baselinePath).freezeSHA256, hash(priorFreezePath));
const allowedChanges = new Set([
  'src/ai/cloud-full-strategy.ts', 'src/controller/store.ts',
  'src/ui/App.tsx', 'src/match/engine.ts', 'index.html', 'vite.config.ts',
  'package.json', 'package-lock.json', 'README.md',
  'scripts/serve.mjs', 'scripts/start-desktop.mjs', 'scripts/start-desktop.ps1',
  'tests/cloud-full-strategy.test.ts',
]);
const oldLauncher = '启动BridgeLab-v5.1.0.cmd';
const newLauncher = '启动BridgeLab-v5.1.1.cmd';
const requiredAdditions = new Set([
  newLauncher, 'scripts/build-v511.mjs', 'scripts/check-v511.mjs', 'scripts/release-v511.mjs',
  'scripts/verify-v511.mjs', 'scripts/package-v511.py',
  'src/ai/cloud-play-context.ts', 'src/ai/cloud-bid-context.ts',
]);
const allowedAdditions = new Set([
  ...requiredAdditions, 'tests/cloud-play-context.test.ts', 'tests/cloud-bid-context.test.ts',
]);
const current = sourceInventory();
const protectedFiles = Object.entries(baseline.files).filter(([name]) => name !== oldLauncher && !allowedChanges.has(name));
for (const [name, digest] of protectedFiles) assert.equal(current[name], digest, 'Preserved source or resource changed: ' + name);
for (const name of Object.keys(current)) {
  assert(baseline.files[name] || allowedChanges.has(name) || allowedAdditions.has(name), 'Unexpected source file: ' + name);
}
for (const name of requiredAdditions) assert(current[name], 'Expected source file is missing: ' + name);
assert(!current[oldLauncher], 'Old launcher present in new delivery');
assert.equal(current[newLauncher], baseline.files[oldLauncher], 'Only the launcher filename may change');
for (const [name, oldText, newText] of [
  ['src/match/engine.ts', "softwareVersion: '5.1.0'", "softwareVersion: '5.1.1'"],
  ['index.html', 'BridgeLab v5.1.0', 'BridgeLab v5.1.1'],
]) {
  const data = fs.readFileSync(path.join(root, name), 'utf8');
  assert(data.includes(newText), 'Version marker missing: ' + name);
  const reverted = createHash('sha256').update(data.replace(newText, oldText)).digest('hex');
  assert.equal(reverted, baseline.files[name], 'Only version metadata may change: ' + name);
}

const targets = Object.keys(current).filter(name => /\.(?:ts|tsx|mts)$/.test(name) && current[name] !== baseline.files[name]);
const config = path.join(root, 'tsconfig.build.json');
const raw = ts.readConfigFile(config, ts.sys.readFile);
assert(!raw.error);
const parsed = ts.parseJsonConfigFileContent(raw.config, ts.sys, root, undefined, config);
const declarations = parsed.fileNames.filter(name => /\.d\.(?:ts|mts)$/.test(name));
const program = ts.createProgram([...targets.map(name => path.join(root, name)), ...declarations], { ...parsed.options, noEmit: true });
const diagnostics = [...parsed.errors, ...program.getOptionsDiagnostics()];
for (const name of targets) {
  const source = program.getSourceFile(path.join(root, name));
  assert(source);
  diagnostics.push(...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source));
}

const generation = process.argv[2] ?? 'working';
assert(/^[a-z0-9-]+$/i.test(generation), 'Invalid check identifier');
const errors = diagnostics.filter(item => item.category === ts.DiagnosticCategory.Error);
const report = evidence + '/TYPECHECK-' + generation + '.json';
writeJSON(report, {
  version,
  status: errors.length ? 'failed' : 'passed',
  checkedFiles: targets,
  protectedFiles: protectedFiles.length,
  preservedEnginesAndModels: true,
  baselineSHA256: hash(baselinePath),
  priorFreezeSHA256: hash(priorFreezePath),
  diagnostics: diagnostics.map(item => ({
    code: item.code,
    category: item.category,
    file: item.file ? path.relative(root, item.file.fileName).replaceAll('\\', '/') : null,
    message: ts.flattenDiagnosticMessageText(item.messageText, '\n'),
  })),
  generatedAt: new Date().toISOString(),
});
console.log(JSON.stringify({ status: errors.length ? 'failed' : 'passed', errors: errors.length, report, protectedFiles: protectedFiles.length }));
if (errors.length) {
  process.stderr.write(ts.formatDiagnosticsWithColorAndContext(errors, {
    getCanonicalFileName: name => name,
    getCurrentDirectory: () => root,
    getNewLine: () => '\n',
  }));
  process.exitCode = 1;
}
