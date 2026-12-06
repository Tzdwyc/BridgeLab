import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { baselinePath, evidence, hash, inventory, readJSON, root, version, writeJSON } from './release-v402.mjs';

const require = createRequire(path.join(root, 'package.json'));
const ts = require('typescript');
const baseline = readJSON(baselinePath);
assert.equal(baseline.baselineVersion, '4.0.1');
assert.equal(baseline.version, version);
const allowedSourceChanges = new Set([
  'src/controller/claim.ts',
  'src/controller/store.ts',
  'src/persistence/session.ts',
  'src/ui/App.tsx',
  'src/match/engine.ts',
]);
assert.equal(baseline.freezeSHA256, 'ee0faccc8a09dac3222b62347060634d008cdcf71d60bf890ee57af0530738f6');
const current = { ...inventory('src', 'src/'), ...inventory('public', 'public/'), ...inventory('vendor', 'vendor/') };
const protectedFiles = Object.entries(baseline.files).filter(([name]) =>
  /^(?:src|public|vendor)\//.test(name) && !allowedSourceChanges.has(name)
);
for (const [name, digest] of protectedFiles) assert.equal(current[name], digest, 'Preserved source or resource changed: ' + name);
for (const name of Object.keys(current)) {
  assert(baseline.files[name] || allowedSourceChanges.has(name), 'Unexpected protected file: ' + name);
}
for (const name of allowedSourceChanges) {
  if (baseline.files[name]) assert(current[name], 'Expected source file is missing: ' + name);
}
for (const [name, oldText, newText] of [
  ['src/match/engine.ts', "softwareVersion: '4.0.1'", "softwareVersion: '4.0.2'"],
  ['index.html', 'BridgeLab v4.0.1', 'BridgeLab v4.0.2'],
]) {
  const data = fs.readFileSync(path.join(root, name), 'utf8');
  assert(data.includes(newText), 'Version marker missing: ' + name);
  const reverted = createHash('sha256').update(data.replace(newText, oldText)).digest('hex');
  assert.equal(reverted, baseline.files[name], 'Only version metadata may change: ' + name);
}

const targets = Object.keys(current).filter(name => /\.(?:ts|tsx|mts)$/.test(name) && current[name] !== baseline.files[name]);
targets.push('vite.config.ts');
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
