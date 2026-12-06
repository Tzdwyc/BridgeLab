// Check only changed integration files semantically; never request whole-program diagnostics.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {requireReviewedIntegration} from './guard-v365-integration.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'artifacts/v365-long-suit-entry/CHANGED_TYPECHECK.json');
const integration = requireReviewedIntegration();
if (fs.existsSync(out)) throw Error('Preserve existing typecheck receipt');
const semantic = ['src/ai/play-advisor-client.ts', 'src/ai/play-advisor-worker.ts',
  'src/ai/play-advisor-public-planning.ts', 'src/ai/public-planning/eligibility.ts',
  'src/ai/public-planning/selection.d.mts', ...(integration.semanticFiles ?? [])];
if (semantic.some(name => !name.startsWith('src/ai/') || name.includes('..') || name.includes('\\')))
  throw Error('Scoped semantic files must stay under src/ai');
const versionOnly = ['src/ui/App.tsx', 'vite.config.ts'];
const started = performance.now();
const configFile = ts.readConfigFile(path.join(root, 'tsconfig.build.json'), ts.sys.readFile);
if (configFile.error) throw Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'));
const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
const roots = [...semantic, ...versionOnly].map(name => path.join(root, name));
console.log('Loading changed-file TypeScript program');
const program = ts.createProgram(roots, {...config.options, noEmit: true});
const diagnostics = [...config.errors, ...program.getOptionsDiagnostics()];
for (const name of [...semantic, ...versionOnly]) {
  const source = program.getSourceFile(path.join(root, name));
  if (!source) throw Error('Changed source missing: ' + name);
  diagnostics.push(...program.getSyntacticDiagnostics(source));
  if (semantic.includes(name)) diagnostics.push(...program.getSemanticDiagnostics(source));
  console.log('Checked ' + name);
}
const errors = diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error);
const report = {version: '3.6.5', status: errors.length ? 'failed' : 'passed', accepted: false,
  scope: 'changed-files-only; App and Vite version edits syntax-only',
  semanticFiles: semantic, syntaxOnlyFiles: versionOnly, fullProgramCheckRun: false,
  plannerIntegrationSHA256: integration.receiptSHA256,
  typescript: ts.version, elapsedMs: performance.now() - started,
  sourceSHA256: Object.fromEntries([...semantic, ...versionOnly].map(name => [name,
    createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')])),
  diagnostics: diagnostics.map(d => ({code: d.code, category: ts.DiagnosticCategory[d.category],
    file: d.file ? path.relative(root, d.file.fileName).split(path.sep).join('/') : null,
    start: d.start ?? null, message: ts.flattenDiagnosticMessageText(d.messageText, '\n')}))};
fs.mkdirSync(path.dirname(out), {recursive: true});
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
if (errors.length) console.error(ts.formatDiagnosticsWithColorAndContext(errors, {
  getCanonicalFileName: f => f, getCurrentDirectory: () => root, getNewLine: () => '\n'}));
console.log(JSON.stringify({status: report.status, elapsedMs: report.elapsedMs, receipt: out}));
process.exitCode = errors.length ? 1 : 0;
