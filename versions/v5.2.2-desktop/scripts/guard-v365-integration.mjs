// Read-only candidate gate. It never grants acceptance or rewrites source/dependencies.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const evidence = path.join(root, 'artifacts/v365-long-suit-entry');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export function requireReviewedIntegration() {
  const policy = JSON.parse(fs.readFileSync(path.join(evidence, 'SOURCE_POLICY.json'), 'utf8'));
  if (policy.version !== '3.6.5' || policy.baselineVersion !== '3.6.4' || policy.integrationComplete !== true)
    throw Error('Final reviewed planner integration is pending; candidate build is disabled');
  const receiptPath = path.join(evidence, 'PLANNER_INTEGRATION.json');
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  if (receipt.version !== '3.6.5' || receipt.baselineVersion !== '3.6.4' ||
      receipt.status !== 'reviewed-for-candidate-build' || receipt.workerWrapperOnly !== true ||
      receipt.oldCertificatePriority !== true || receipt.training !== 0 || receipt.newMotherDeals !== 0 ||
      receipt.ddReferenceUsedForSelection !== false)
    throw Error('Reviewed integration scope/boundary is absent');
  if (!receipt.plannerSourceSHA256 || !Object.keys(receipt.plannerSourceSHA256).length ||
      !Array.isArray(receipt.bundledWorkerMarkers) || !receipt.bundledWorkerMarkers.length)
    throw Error('Reviewed planner files and bundled-worker markers are required');
  for (const [name, hash] of Object.entries(receipt.plannerSourceSHA256)) {
    if (!name.startsWith('src/ai/long-suit-entry/') || name.includes('..') || name.includes('\\') ||
        sha(path.join(root, name)) !== hash || policy.sourceFiles[name] !== hash)
      throw Error('Reviewed planner hash/path mismatch: ' + name);
  }
  for (const [name, hash] of Object.entries(policy.sourceFiles)) {
    if (!(name.startsWith('src/') || name.startsWith('public/')) || name.includes('..') ||
        name.includes('\\') || sha(path.join(root, name)) !== hash)
      throw Error('Source policy stale: ' + name);
  }
  // Read-only source audit before scoped diagnostics or bundling.
  execFileSync(process.env.BRIDGELAB_PYTHON || 'python',
    [path.join(root, 'scripts/verify-v365-delivery.py'), '--source-only'],
    {cwd: root, windowsHide: true, maxBuffer: 16 * 1024 * 1024});
  return {...receipt, receiptSHA256: sha(receiptPath)};
}
