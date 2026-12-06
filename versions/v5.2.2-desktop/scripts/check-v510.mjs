import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { baselinePath, evidence, hash, priorFreezePath, readJSON, root, sourceInventory, version, writeJSON } from './release-v510.mjs';

const require = createRequire(path.join(root, 'package.json'));
const ts = require('typescript');
const baseline = readJSON(priorFreezePath);
assert.equal(baseline.version, '5.0.1');
assert.equal(baseline.status, 'passed');
assert.equal(hash(priorFreezePath), '057c4f4a6c593326c63de5941d7365a4371d973a36001af77ebf49bfbd034f17');
assert.equal(readJSON(baselinePath).freezeSHA256, hash(priorFreezePath));
const allowedChanges = new Set([
  'src/ai/cloud-client.ts', 'src/controller/store.ts', 'src/persistence/session.ts',
  'src/core/types.ts', 'src/core/game.ts', 'src/core/record.ts',
  'src/ui/App.tsx', 'src/ui/App.module.css', 'src/ui/AnalysisPage.tsx', 'src/ui/CloudModelSettings.tsx', 'src/ui/MatchPages.tsx',
  'src/match/engine.ts', 'index.html', 'vite.config.ts', 'package.json', 'package-lock.json', 'README.md',
  'scripts/model-api.mjs', 'scripts/serve.mjs', 'scripts/start-desktop.mjs', 'scripts/start-desktop.ps1',
  'tests/model-api.test.mjs', 'tests/v5-cloud-table.test.ts',
]);
const oldLauncher = '启动BridgeLab-v5.0.1.cmd';
const newLauncher = '启动BridgeLab-v5.1.0.cmd';
const requiredAdditions = new Set([
  newLauncher, 'scripts/build-v510.mjs', 'scripts/check-v510.mjs', 'scripts/release-v510.mjs',
  'scripts/verify-v510.mjs', 'scripts/package-v510.py', 'src/ai/cloud-full-strategy.ts',
]);
const allowedAdditions = new Set([
  ...requiredAdditions, 'tests/cloud-full-strategy.test.ts', 'tests/cloud-full-runtime.test.ts',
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
  ['src/match/engine.ts', "softwareVersion: '5.0.1'", "softwareVersion: '5.1.0'"],
  ['index.html', 'BridgeLab v5.0.1', 'BridgeLab v5.1.0'],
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
