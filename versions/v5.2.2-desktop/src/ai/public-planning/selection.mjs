// Production selection adapter, extracted from the sealed experimental worker.
// No Node APIs, DDS, game state, scores, seeds, hidden hands or case identifiers.
import * as proof from './public-proof.mjs';
import * as plugin from './bridge-plans.mjs';

const plain = x => x !== null && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
function assert(condition, message = 'Invalid public planning state') {
  if (!condition) throw new Error(message);
}
function freeze(x) {
  if (x && typeof x === 'object' && !Object.isFrozen(x)) { Object.freeze(x); Object.values(x).forEach(freeze); }
  return x;
}
function legal(o, id) { return typeof id === 'string' && o.legalCards.some(c => c.id === id); }
function canonicalJSON(x) {
  return JSON.stringify(x, (_key, value) => plain(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}
const stores = new WeakMap();
/** A store is worker-local; trusted engine certificates never cross serialization. */
export function createPublicPlanningStore() {
  const token = Object.freeze({});
  stores.set(token, {certificates: new Map(), pluginPlans: new Map(), accepted: new Map(),
    audited: new Set(), certificateIds: new WeakMap(), nextCertificateId: 0});
  return token;
}
function certificateId(certificate, state) {
  if (!state.certificateIds.has(certificate)) state.certificateIds.set(certificate, `certificate-${++state.nextCertificateId}`);
  return state.certificateIds.get(certificate);
}
export const PUBLIC_PROOF_OPTIONS = Object.freeze({maxNodes: 50000, maxMs: 500, maxRemainingTricks: 5});
/** Public-observation/formal-card-only entry point for zero-DDS production-path replay.
 * Only the opaque store mutates; no model values or formal candidate scores enter.
 * Supplied observations are normalized, board is discarded, and controller is checked.
 */
export async function decidePublicPlanning(observation, formalCardId, store) {
  const state = stores.get(store);
  assert(state, 'Create a worker-local public planning store first');
  const {certificates, pluginPlans, accepted, audited} = state;
  const o = freeze(proof.normalizePublicProofObservation(observation));
  assert(o.seat === o.contract.declarer && [o.seat, o.contract.dummy].includes(o.actingSeat), 'Declarer controller required');
  assert(legal(o, formalCardId), 'Formal advisor returned an illegal or missing card');
  const proofOptions = PUBLIC_PROOF_OPTIONS;
  const role = ['N', 'S'].includes(o.seat) === ['N', 'S'].includes(o.contract.declarer) ? 'declaring' : 'defending';
  let proposed = formalCardId, source = 'formal', reason = 'formal-only', searchStats = null, certId = null;
  let candidateCertificate = null, candidatePlan = null, auditCertificate, fromExistingCertificate = false;
  let reproofStats = null, replacedByFormalReproof = false;
  const enabled = true;
  const stateKey = canonicalJSON(o), controller = o.seat;
  const proofStarted = performance.now();
  const configuredMaxMs = proofOptions.maxMs, configuredMaxNodes = proofOptions.maxNodes;
  assert(Number.isInteger(configuredMaxMs) && configuredMaxMs >= 1 && configuredMaxMs <= 24000);
  assert(Number.isInteger(configuredMaxNodes) && configuredMaxNodes >= 1 && configuredMaxNodes <= 1000000);
  let usedNodes = 0, allocatedMaxMs = 0, proofSearches = 0;
  function remainingProof() {
    return {maxMs: Math.max(0, Math.floor(configuredMaxMs - (performance.now() - proofStarted))), maxNodes: configuredMaxNodes - usedNodes};
  }
  function runProof() {
    const remaining = remainingProof();
    if (remaining.maxMs < 1 || remaining.maxNodes < 1) return null;
    allocatedMaxMs += remaining.maxMs; proofSearches++;
    const result = proof.searchPublicProof(o, formalCardId, {...proofOptions, ...remaining});
    usedNodes += result.stats.nodes;
    assert(usedNodes <= configuredMaxNodes, 'Shared proof node budget exceeded');
    return result;
  }
  if (enabled) {
    // Trusted original objects only; serialized audit copies are never read back.
    const saved = certificates.get(controller);
    if (saved) {
      const hit = proof.lookupPublicProof(o, saved.certificate);
      if (!hit.valid || hit.goalSatisfied) certificates.delete(controller);
      else {
        assert(legal(o, hit.cardId));
        proposed = hit.cardId; source = 'certificate'; reason = 'trusted-continuation';
        candidateCertificate = saved.certificate; certId = saved.id; fromExistingCertificate = true;
      }
    }
    // A cached accepted action must still have its supporting executable
    // certificate or conditional plan. Never resurrect a revoked plan.
    if (!candidateCertificate && plugin) {
      const cached = accepted.get(stateKey);
      if (cached?.plan && cached.source === 'conditional') {
        const follow = await plugin.followPlan(o, cached.plan);
        assert(plain(follow) && typeof follow.valid === 'boolean');
        if (follow.valid && !follow.goalSatisfied && legal(o, cached.cardId)) {
          candidatePlan = cached.plan; proposed = cached.cardId;
          source = 'conditional'; reason = 'accepted-public-state-cache';
        }
      }
    }
    if (!candidateCertificate && !candidatePlan) {
      const cached = accepted.get(stateKey);
      if (cached?.certificate) {
        const hit = proof.lookupPublicProof(o, cached.certificate);
        if (hit.valid && !hit.goalSatisfied && legal(o, hit.cardId)) {
          proposed = hit.cardId; candidateCertificate = cached.certificate;
          certId = cached.certId; source = 'certificate'; reason = 'accepted-public-state-cache'; fromExistingCertificate = true;
        }
      }
    }
    if (!candidateCertificate && !candidatePlan) {
      const result = runProof();
      searchStats = result?.stats ?? null; reason = result?.status ?? 'proof-budget-exhausted';
      if (result?.certificate) {
        const hit = proof.lookupPublicProof(o, result.certificate);
        assert(hit.valid && !hit.goalSatisfied && legal(o, hit.cardId), 'Generated certificate failed lookup');
        proposed = hit.cardId; candidateCertificate = result.certificate;
        certId = certificateId(result.certificate, state); source = 'certificate';
      }
      if (result?.status === 'goal-satisfied') {
        pluginPlans.delete(controller); certificates.delete(controller);
      } else if (!candidateCertificate && plugin) {
        let next;
        const prior = pluginPlans.get(controller);
        if (prior) {
          next = await plugin.followPlan(o, prior);
          assert(plain(next) && typeof next.valid === 'boolean', 'Invalid followPlan result');
          if (!next.valid || next.goalSatisfied) { pluginPlans.delete(controller); next = null; }
          else candidatePlan = next.plan ?? prior;
        }
        if (!next) {
          next = await plugin.proposePlan(o, formalCardId);
          if (next !== null) { assert(plain(next) && Object.hasOwn(next, 'plan'), 'Invalid proposePlan result'); candidatePlan = next.plan; }
        }
        if (next) {
          assert(legal(o, next.cardId), 'Plugin returned illegal card');
          assert(candidatePlan !== null && candidatePlan !== undefined, 'Missing conditional plan');
          proposed = next.cardId; source = 'conditional'; reason = String(next.reason ?? 'conditional-public-plan');
        }
      }
    }
    if (fromExistingCertificate && proposed !== formalCardId) {
      const remaining = remainingProof(), before = performance.now(), result = runProof();
      const formallyProven = result?.status === 'preferred-proven' && result.cardId === formalCardId && Boolean(result.certificate);
      reproofStats = {attempted: result !== null, status: result?.status ?? 'shared-budget-exhausted',
        stats: result?.stats ?? null, remainingBudgetAtStart: remaining, elapsedMs: performance.now() - before,
        replacedExistingCertificate: false, keptExistingGuarantee: true};
      if (formallyProven) {
        const hit = proof.lookupPublicProof(o, result.certificate);
        assert(hit.valid && !hit.goalSatisfied && hit.cardId === formalCardId, 'Formal reproof failed trusted lookup');
        proposed = formalCardId; candidateCertificate = result.certificate; certId = certificateId(result.certificate, state);
        reason = 'formal-reproved-with-complete-certificate'; replacedByFormalReproof = true;
        reproofStats.replacedExistingCertificate = true;
      }
      // Unknown/not-proven/outside-scope never displace the valid old policy.
    }
  }
  const selected = proposed;
  const executesPlan = proposed === selected;
  if (enabled && executesPlan && candidateCertificate) {
    certificates.set(controller, {certificate: candidateCertificate, id: certId});
    pluginPlans.delete(controller);
    if (!accepted.has(stateKey) || replacedByFormalReproof) accepted.set(stateKey, {certificate: candidateCertificate, certId, cardId: selected, source});
  } else if (enabled && executesPlan && candidatePlan) {
    pluginPlans.set(controller, freeze(structuredClone(candidatePlan)));
    if (!accepted.has(stateKey)) accepted.set(stateKey, {plan: freeze(structuredClone(candidatePlan)), cardId: selected, source});
  } else {
    certificates.delete(controller); pluginPlans.delete(controller);
  }
  if (candidateCertificate && !audited.has(certId)) {
    // postMessage clones for audit; continuation retains the frozen original.
    auditCertificate = candidateCertificate; audited.add(certId);
  }
  const publicPlanning = {version: 'public-planning-runtime-v1', mode: 'apply',
    enabled, formalCardId, selected, proposed, override: selected !== formalCardId,
    source, role, conditional: source === 'conditional', reason, searchStats, reproofStats, certId,
    proofBudget: {configuredMaxMs, configuredMaxNodes, usedNodes, proofSearches, allocatedMaxMs,
      elapsedMs: performance.now() - proofStarted, exceededConfiguredMs: performance.now() - proofStarted > configuredMaxMs},
    planRetained: executesPlan && Boolean(candidateCertificate || candidatePlan),
    ...(auditCertificate ? {auditCertificate} : {})};
  return {cardId: selected, publicPlanning};
}
