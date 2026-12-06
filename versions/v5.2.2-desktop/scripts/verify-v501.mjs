import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { baselinePath, buildInputs, buildPath, evidence, hash, inventory, priorFreezePath, readJSON, receipt, root, sourceInventory, version, writeJSON } from './release-v501.mjs';

const acceptancePath = evidence + '/FINAL_ACCEPTANCE.json';

function verifyBuild(generation, distDirectory = buildPath(generation) + '/dist') {
  assert(/^v\d{3}$/.test(generation), 'Supply --build vNNN');
  const directory = buildPath(generation);
  const build = readJSON(directory + '/BUILD.json');
  assert.equal(build.version, version);
  assert.equal(build.status, 'passed');
  assert.equal(build.generation, generation);
  assert.deepEqual(buildInputs(), build.inputs, 'Build inputs changed since compilation');
  assert.deepEqual(inventory(distDirectory), build.distFiles, 'Candidate dist changed since compilation');
  assert.equal(build.distFiles[build.mainBundle], build.mainSHA256);
  assert.equal(build.distFiles[build.playWorker], build.playWorkerSHA256);
  assert.equal(build.distFiles[build.biddingWorker], build.biddingWorkerSHA256);
  assert.equal(hash(evidence + '/TYPECHECK-' + generation + '.json'), build.typecheckSHA256);
  return build;
}

function verifyAcceptance(acceptance, build) {
  assert.equal(acceptance.status, 'passed', 'Desktop QA must pass before freezing');
  assert.equal(acceptance.build.version, 'v' + version);
  assert.equal(acceptance.build.number, build.generation);
  assert.equal(acceptance.build.mainBundle, build.mainBundle);
  assert.equal(acceptance.build.mainSHA256, build.mainSHA256);

}

function unitEvidence(generation) {
  const comparison = evidence + '/UNIT_BASELINE_COMPARISON-' + generation + '.json';
  if (!fs.existsSync(path.join(root, comparison))) return {};
  const report = readJSON(comparison);
  assert.equal(report.version, version);
  assert.equal(report.buildGeneration, generation);
  assert.equal(report.newFailuresInExercisedSuites, 0);
  const result = { [comparison]: hash(comparison) };
  for (const [name, expected] of Object.entries(report.rawReports)) {
    assert(/^UNIT-[a-z0-9-]+\.json$/i.test(name));
    const relative = evidence + '/' + name;
    assert.equal(hash(relative), expected);
    result[relative] = expected;
  }
  return result;
}

if (process.argv.includes('--freeze')) {
  assert(!fs.existsSync(path.join(root, receipt)), 'Freeze already exists; preserve the accepted generation');
  const generation = process.argv[process.argv.indexOf('--build') + 1];
  const build = verifyBuild(generation);
  const externalIndex = process.argv.indexOf('--acceptance');
  assert(externalIndex >= 0 && process.argv[externalIndex + 1], 'Supply --acceptance with the approved desktop QA receipt');
  const acceptanceBytes = fs.readFileSync(path.resolve(process.argv[externalIndex + 1]));
  verifyAcceptance(JSON.parse(acceptanceBytes), build);
  const finalAcceptance = path.join(root, acceptancePath);
  if (fs.existsSync(finalAcceptance)) assert(acceptanceBytes.equals(fs.readFileSync(finalAcceptance)), 'An alternate QA receipt is already saved');
  else fs.writeFileSync(finalAcceptance, acceptanceBytes, { flag: 'wx' });

  const distribution = path.join(root, 'dist');
  if (!fs.existsSync(distribution)) {
    const staging = fs.mkdtempSync(path.join(root, evidence, 'promotion-'));
    const stagedDist = path.join(staging, 'dist');
    fs.cpSync(path.join(root, buildPath(generation), 'dist'), stagedDist, { recursive: true, errorOnExist: true, force: false });
    assert.deepEqual(inventory(path.relative(root, stagedDist)), build.distFiles);
    fs.renameSync(stagedDist, distribution);
    fs.rmdirSync(staging);
  }
  assert.deepEqual(inventory('dist'), build.distFiles, 'Existing dist differs from the accepted generation');

  writeJSON(receipt, {
    version,
    status: 'passed',
    buildGeneration: generation,
    createdAt: new Date().toISOString(),
    files: sourceInventory(),
    distFiles: build.distFiles,
    mainBundle: build.mainBundle,
    mainSHA256: build.mainSHA256,
    biddingWorker: build.biddingWorker,
    biddingWorkerSHA256: build.biddingWorkerSHA256,
    playWorker: build.playWorker,
    playWorkerSHA256: build.playWorkerSHA256,
    baselineSHA256: hash(baselinePath),
    priorFreezeSHA256: hash(priorFreezePath),
    acceptanceSHA256: hash(acceptancePath),
    buildReceiptSHA256: hash(buildPath(generation) + '/BUILD.json'),
    typecheckSHA256: build.typecheckSHA256,
    unitEvidence: unitEvidence(generation),
  });
}

if (process.argv.includes('--candidate')) {
  const generation = process.argv[process.argv.indexOf('--candidate') + 1];
  const build = verifyBuild(generation);
  console.log(JSON.stringify({ status: 'passed', generation, mainBundle: build.mainBundle, mainSHA256: build.mainSHA256 }));
} else {
  const frozen = readJSON(receipt);
  assert.equal(frozen.version, version);
  assert.equal(frozen.status, 'passed');
  const build = verifyBuild(frozen.buildGeneration, 'dist');
  assert.deepEqual(sourceInventory(), frozen.files, 'Source differs from accepted freeze');
  assert.deepEqual(inventory('dist'), frozen.distFiles, 'Delivered web resources differ');
  assert.deepEqual(build.distFiles, frozen.distFiles, 'Promoted dist differs from accepted build');
  assert.equal(frozen.mainBundle, build.mainBundle);
  assert.equal(frozen.biddingWorker, build.biddingWorker);
  assert.equal(frozen.biddingWorkerSHA256, build.biddingWorkerSHA256);
  assert.equal(frozen.playWorker, build.playWorker);
  assert.equal(frozen.playWorkerSHA256, build.playWorkerSHA256);
  assert.equal(frozen.mainSHA256, build.mainSHA256);
  assert.equal(hash(baselinePath), frozen.baselineSHA256);
  assert.equal(hash(priorFreezePath), frozen.priorFreezeSHA256);
  assert.equal(hash(acceptancePath), frozen.acceptanceSHA256);
  assert.equal(hash(buildPath(frozen.buildGeneration) + '/BUILD.json'), frozen.buildReceiptSHA256);
  assert.equal(build.typecheckSHA256, frozen.typecheckSHA256);
  assert.deepEqual(unitEvidence(frozen.buildGeneration), frozen.unitEvidence);
  verifyAcceptance(readJSON(acceptancePath), build);
  console.log(JSON.stringify({
    status: 'passed', sourceFiles: Object.keys(frozen.files).length, distFiles: Object.keys(frozen.distFiles).length,
    mainBundle: frozen.mainBundle, mainSHA256: frozen.mainSHA256, freezePath: path.join(root, receipt), freezeSHA256: hash(receipt),
  }));
}
