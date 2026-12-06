import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');
const file = path.join(root, 'tsconfig.build.json');
const raw = ts.readConfigFile(file, ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(raw.config, ts.sys, root, undefined, file);
const targets = [
  'src/ui/App.tsx', 'src/ui/TableSurface.tsx', 'src/ui/TrickScore.tsx', 'src/ui/TutorialPage.tsx',
  'src/ui/MatchPages.tsx', 'src/ui/CloudModelSettings.tsx', 'src/ui/RobotModelChoice.tsx',
  'src/controller/store.ts', 'src/ai/cloud-client.ts', 'src/ai/cloud-full-strategy.ts', 'src/match/engine.ts',
].map(relative => path.join(root, relative));
const declarations = parsed.fileNames.filter(name => /\.d\.(ts|mts)$/.test(name));
const program = ts.createProgram([...targets, ...declarations], { ...parsed.options, noEmit: true });
const diagnostics = [...parsed.errors, ...program.getOptionsDiagnostics(), ...targets.flatMap(name => {
  const source = program.getSourceFile(name);
  return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
})];
const errors = diagnostics.filter(issue => issue.category === ts.DiagnosticCategory.Error);
if (errors.length) {
  process.stderr.write(ts.formatDiagnosticsWithColorAndContext(errors, {
    getCanonicalFileName: name => name,
    getCurrentDirectory: () => root,
    getNewLine: () => '\n',
  }));
  process.exitCode = 1;
}
console.log(JSON.stringify({ checkedFiles: targets.map(name => path.relative(root, name)), errors: errors.length }));
