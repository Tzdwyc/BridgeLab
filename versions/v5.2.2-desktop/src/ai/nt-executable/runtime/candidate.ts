import { advisePlayWithPublicPlanning, createPublicPlanningAdvisorRuntime } from '../../play-advisor-public-planning';
import { sampleDeals, samplePhysicalDeals, CONSTRAINED_EMPTY } from '../../play-sampler';
import type { PlayAdviceRequest, PlayDecision } from '../../play-advisor-types';
import type { PlayObservation } from '../../observation';
import { sideOf } from '../../../core/types';
import { proposePlans, startPlan, advancePlan, type PlanSpec, type PlanMemory } from '../planner/policies';
import { assertObservationBoundary, evaluatePairedPlans } from './rollout';
import { traceFingerprint } from './fingerprint';
import { canonical } from '../planner/route-core.mjs';
import { createObserverPolicy } from './observer-policy';
import { isDeclarerChallenge } from '../../public-planning/eligibility';
import { createLegacyMirror, replayLegacyMirror, checkpointLegacyMirror, describeLegacyAnchorCheckpoint } from './legacy-anchor';

type Active = { spec: PlanSpec; memory: PlanMemory; selectedAtPly: number; board: number };
export function createCandidateRuntime() {
  return { base: createPublicPlanningAdvisorRuntime(), active: null as Active | null, legacyMirror: createLegacyMirror() };
}
function scope(o: PlayObservation) {
  return o.contract.strain === 'NT' && !!o.dummy && o.seat === o.contract.declarer
    && [o.seat, o.contract.dummy].includes(o.actingSeat);
}

export interface SingleLayoutContractEvidence {
  version: 'single-layout-removal-contract-evidence-v1';
  selectedPlanId: string; anchorPlanId: string | null;
  comparisonComplete: boolean; validEqualSupport: boolean; support: number;
  selectedMadeCount: number | null; anchorMadeCount: number | null;
  perWorldDelta: number[]; fullAdvantage: number | null; leaveOneOutAdvantages: number[];
  supported: boolean; reason: string;
}

/** Pure recorded paired-evidence assessment; no ranking, resampling or mutation. */
export function assessSingleLayoutContractEvidence(evaluation: unknown, selectedPlanId: string): SingleLayoutContractEvidence {
  const evidence: SingleLayoutContractEvidence = {
    version: 'single-layout-removal-contract-evidence-v1', selectedPlanId, anchorPlanId: null,
    comparisonComplete: false, validEqualSupport: false, support: 0,
    selectedMadeCount: null, anchorMadeCount: null, perWorldDelta: [], fullAdvantage: null,
    leaveOneOutAdvantages: [], supported: false, reason: 'invalid-comparison-record',
  };
  const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const reject = (reason: string): SingleLayoutContractEvidence => ({ ...evidence, reason });
  if (!record(evaluation)) return reject('invalid-comparison-record');
  evidence.comparisonComplete = evaluation.complete === true;
  if (typeof evaluation.anchorPlanId === 'string') evidence.anchorPlanId = evaluation.anchorPlanId;
  if (!evidence.comparisonComplete || evaluation.doneReason !== 'complete-paired-comparison')
    return reject('incomplete-paired-comparison');
  if (typeof selectedPlanId !== 'string' || evaluation.selectedPlanId !== selectedPlanId)
    return reject('point-winner-identity-mismatch');
  const support = evaluation.requestedWorldCount;
  if (typeof support !== 'number' || !Number.isInteger(support) || support <= 0 ||
      evaluation.completedWorldCount !== support || !Array.isArray(evaluation.perPlan) || !evaluation.perPlan.length)
    return reject('invalid-or-mismatched-world-support');
  const rows = evaluation.perPlan, expectedSimulations = support * rows.length;
  if (evaluation.requestedSimulationCount !== expectedSimulations || evaluation.simulationCount !== expectedSimulations ||
      evaluation.terminalSimulationCount !== expectedSimulations)
    return reject('incomplete-or-mismatched-simulation-support');
  const ids = new Set<string>(), flags = new Map<string, boolean[]>();
  for (const row of rows) {
    if (!record(row) || typeof row.planId !== 'string' || ids.has(row.planId) ||
        !Array.isArray(row.outcomes) || row.outcomes.length !== support)
      return reject('invalid-or-unequal-plan-support');
    ids.add(row.planId);
    const made: boolean[] = [];
    for (const outcome of row.outcomes) {
      if (!record(outcome) || outcome.complete !== true || outcome.doneReason !== 'full-52' ||
          outcome.totalPlies !== 52 || typeof outcome.made !== 'boolean')
        return reject('incomplete-or-invalid-world-outcome');
      made.push(outcome.made);
    }
    if (!record(row.metrics) || row.metrics.madeCount !== made.reduce((sum, value) => sum + Number(value), 0))
      return reject('recorded-made-count-mismatch');
    flags.set(row.planId, made);
  }
  const anchor = evidence.anchorPlanId === null ? undefined : flags.get(evidence.anchorPlanId);
  const selected = flags.get(selectedPlanId);
  if (!anchor || !selected) return reject('missing-anchor-or-selected-plan');
  evidence.validEqualSupport = true; evidence.support = support;
  evidence.selectedMadeCount = selected.reduce((sum, value) => sum + Number(value), 0);
  evidence.anchorMadeCount = anchor.reduce((sum, value) => sum + Number(value), 0);
  evidence.perWorldDelta = selected.map((value, index) => Number(value) - Number(anchor[index]));
  evidence.fullAdvantage = evidence.perWorldDelta.reduce((sum, delta) => sum + delta, 0);
  const fullAdvantage = evidence.fullAdvantage;
  evidence.leaveOneOutAdvantages = evidence.perWorldDelta.map(delta => fullAdvantage - delta);
  evidence.supported = evidence.leaveOneOutAdvantages.every(advantage => advantage > 0);
  evidence.reason = evidence.supported ? 'positive-after-every-single-layout-removal'
    : 'not-positive-after-every-single-layout-removal';
  return evidence;
}

export interface SameStartContinuationEvidence {
  version: 'same-start-continuation-v1'; selectedPlanId: string;
  baselineCardId: string | null; actualProgramCardId: string | null;
  modeledRootCardIds: Array<string | null>;
  validEqualSupport: boolean; support: number;
  sameActualStart: boolean; modeledStartConsistent: boolean;
  supported: boolean; reason: string;
}

/** Pure controller-scope check; the point winner and every world remain intact. */
export function assessSameStartContinuation(evaluation: unknown, selectedPlanId: string,
  baselineCardId: string, actualProgramCardId: string): SameStartContinuationEvidence {
  const validCards = typeof baselineCardId === 'string' && baselineCardId.length > 0 &&
    typeof actualProgramCardId === 'string' && actualProgramCardId.length > 0;
  const evidence: SameStartContinuationEvidence = {
    version: 'same-start-continuation-v1', selectedPlanId,
    baselineCardId: typeof baselineCardId === 'string' ? baselineCardId : null,
    actualProgramCardId: typeof actualProgramCardId === 'string' ? actualProgramCardId : null,
    modeledRootCardIds: [], validEqualSupport: false, support: 0,
    sameActualStart: validCards && baselineCardId === actualProgramCardId,
    modeledStartConsistent: false, supported: false, reason: 'invalid-required-start-card',
  };
  if (!validCards) return evidence;
  // Reuse only the unchanged V5 structural validation. Its gain/support decision
  // is deliberately not an extra condition of this separate same-start check.
  const matrix = assessSingleLayoutContractEvidence(evaluation, selectedPlanId);
  evidence.validEqualSupport = matrix.validEqualSupport;
  evidence.support = matrix.support;
  if (!matrix.comparisonComplete || !matrix.validEqualSupport) {
    evidence.reason = 'incomplete-or-invalid-chosen-matrix'; return evidence;
  }
  const rows = (evaluation as { perPlan: Array<{ planId: string; outcomes: Array<{ publicTransitions?: unknown }> }> }).perPlan;
  const selected = rows.find(row => row.planId === selectedPlanId)!;
  evidence.modeledRootCardIds = selected.outcomes.map(outcome => {
    if (!Array.isArray(outcome.publicTransitions) || !outcome.publicTransitions.length) return null;
    const first: unknown = outcome.publicTransitions[0];
    if (first === null || typeof first !== 'object' || Array.isArray(first)) return null;
    const cardId = (first as { cardId?: unknown }).cardId;
    return typeof cardId === 'string' && cardId.length > 0 ? cardId : null;
  });
  if (evidence.modeledRootCardIds.some(cardId => cardId === null)) {
    evidence.reason = 'missing-or-invalid-modeled-root-transition'; return evidence;
  }
  evidence.modeledStartConsistent = evidence.modeledRootCardIds.every(cardId => cardId === actualProgramCardId);
  evidence.supported = evidence.sameActualStart && evidence.modeledStartConsistent;
  evidence.reason = !evidence.sameActualStart ? 'actual-program-start-differs-from-current-baseline'
    : !evidence.modeledStartConsistent ? 'modeled-program-root-start-mismatch' : 'same-start-continuation-supported';
  return evidence;
}

/** Exactly one live v365 baseline; all hypothetical policy work is public-only. */
export async function adviseCandidate(request: PlayAdviceRequest, runtime: ReturnType<typeof createCandidateRuntime>,
  onProgress?: (decision: PlayDecision) => void): Promise<PlayDecision & { executablePlanning: any }> {
  const started = performance.now(), obs = structuredClone(request.observation);
  const baseline = await advisePlayWithPublicPlanning(request, runtime.base, onProgress);
  // A completed actual baseline, including source certificate priority, remains
  // available to the main-thread client if the worker is subsequently aborted.
  onProgress?.(structuredClone(baseline));
  // Replay B's public long selector on this copy's OWN store, including active
  // C turns. The real B runtime/store is never copied or modified.
  const legacyMirror = replayLegacyMirror(runtime.legacyMirror, obs, baseline, isDeclarerChallenge(request));
  // No second original-core call. This callback captures only the completed
  // actual current observation's baseline choice, never any GameState.
  const ordinaryOptions = { ordinaryChoice: () => ({ cardId: baseline.cardId,
    source: 'actual-v365' as const, reason: 'already-computed-original-v365' }) };
  const ply = obs.completedTricks.length * 4 + obs.currentTrick.length;
  const baseInfo = { version: 'nt-executable-core-v7', v365CardId: baseline.cardId,
    rawCoreCardId: baseline.publicPlanning?.formalCardId ?? baseline.cardId,
    source: 'v365', override: false, status: 'not-applicable', actualPly: ply,
    surrogateModel: 'observer-dds8-with-mirrored-public-long-anchor-v7',
    legacyMirror, legacyMirrorFailure: legacyMirror.structuralFailure,
    simulatedAnchorIsNotActualV365Continuation: true, actualDefenseUnchanged: true };
  const keep = (reason: string, extra: any = {}) => ({ ...baseline,
    executablePlanning: { ...baseInfo, reason, wallMs: performance.now() - started, ...extra } });
  // The same worker also handles defenders. Ordinary opponent turns must not
  // erase the declarer's public program; subsequent actual history validates it.
  if (runtime.active && (runtime.active.board !== obs.board || ply < runtime.active.selectedAtPly ||
      runtime.active.spec.rootIdentity !== canonical([obs.contract.declarer, obs.contract, obs.vulnerability, obs.auction]))) runtime.active = null;
  if (!scope(obs)) return keep('outside-nt-declarer-scope');
  assertObservationBoundary(obs);
  if (baseline.publicPlanning?.source === 'certificate') {
    runtime.active = null; return keep('original-complete-certificate-priority', { certificateProtected: true });
  }
  if (obs.tricksWon[sideOf(obs.seat)] >= obs.contract.level + 6) {
    runtime.active = null; return keep('contract-already-made');
  }
  if (legacyMirror.structuralFailure) {
    runtime.active = null; return keep('public-legacy-mirror-failure-original-retained', { status: 'structural-mirror-failure' });
  }
  if (runtime.active) {
    const active = runtime.active, next = advancePlan(obs, active.spec, active.memory, ordinaryOptions);
    if (next.status === 'continue' && next.cardId) {
      if (!obs.legalCards.some(card => card.id === next.cardId)) throw new Error('Active program selected illegal card');
      runtime.active = { ...active, memory: next.memory };
      return { ...baseline, cardId: next.cardId, executablePlanning: { ...baseInfo,
        status: 'complete', source: 'executable-program', override: next.cardId !== baseline.cardId,
        reason: next.reason, programId: active.spec.id, spec: active.spec, memory: next.memory,
        actionAuthority: next.actionAuthority, ordinaryDelegation: next.ordinaryDelegation ?? null,
        delegatedToActualBaseline: next.actionAuthority === 'ordinary' && next.cardId === baseline.cardId && next.ordinaryDelegation?.source === 'actual-v365',
        selectedAtPly: active.selectedAtPly, continued: true, wallMs: performance.now() - started } };
    }
    runtime.active = null;
    // Ended/invalid programs return to the live original on this step. A later
    // natural key decision may propose a fresh public program; no undo fiction.
    return keep(next.reason, { programEnded: true, endedStatus: next.status,
      ...(next.status === 'unknown' ? { status: 'partial', ordinaryUnknown: true } : {}),
      actionAuthority: next.actionAuthority, ordinaryDelegation: next.ordinaryDelegation ?? null,
      previousProgramId: active.spec.id, selectedAtPly: active.selectedAtPly });
  }
  if (obs.completedTricks.length >= 8 || obs.currentTrick.length !== 0) return keep('not-an-early-free-lead');
  if (baseline.engine !== 'sampled-dds' || baseline.sampleCount < 1) return keep('original-safety-result-retained');
  const plans = proposePlans(obs, baseline.cardId);
  if (plans.length <= 1) return keep('no-independent-long-suit-program', { plans });
  const deadlineMs = started + 26000;
  if (performance.now() >= deadlineMs) return keep('no-comparison-headroom');
  let legacyAnchor: ReturnType<typeof checkpointLegacyMirror>;
  try { legacyAnchor = checkpointLegacyMirror(runtime.legacyMirror); }
  catch (error) {
    runtime.legacyMirror.healthy = false; runtime.legacyMirror.failureReason = 'public-legacy-checkpoint-error:' + String(error);
    legacyMirror.status = 'structural-failure'; legacyMirror.structuralFailure = true; legacyMirror.reason = runtime.legacyMirror.failureReason;
    return keep('public-legacy-checkpoint-failure-original-retained', { status: 'structural-mirror-failure', legacyMirrorFailure: true });
  }
  let batch: ReturnType<typeof sampleDeals>, sampleSource = 'existing-constrained-sampler';
  try { batch = sampleDeals(obs, request.system, 24); }
  catch (error) {
    if (!(error instanceof Error) || error.message !== CONSTRAINED_EMPTY) throw error;
    batch = samplePhysicalDeals(obs, 24, { deadlineMs, now: () => performance.now() });
    sampleSource = 'existing-physical-empty-rescue';
  }
  if (!batch.samples.length) return keep('no-valid-hypothesis');
  const selectedSamples = batch.samples.slice(0, 8);
  const engine = await runtime.base.formal.getEngine!();
  const observer = createObserverPolicy(engine, { deadlineMs, system: request.system });
  const evaluation = evaluatePairedPlans(obs, selectedSamples.map(sample => sample.hands), plans, 'anchor',
    { deadlineMs, system: request.system, proxyPolicy: observer.policy, legacyAnchor });
  const info = { plans, sampleSource, sampleAttempts: batch.attempts,
    requestedHypothesisCount: 24, returnedHypothesisCount: batch.samples.length,
    selectedOuterWorldCount: selectedSamples.length, hypotheticalLayoutCount: selectedSamples.length,
    hypothesisCountPolicy: 'first-min-8-valid-of-existing-24-stream-equal-support-no-promotion',
    returnedSampleLayoutFingerprints: batch.samples.map(sample => traceFingerprint(sample.key)),
    sampleLayoutFingerprints: selectedSamples.map(sample => traceFingerprint(sample.key)),
    observerPolicy: observer.stats, legacyAnchorCheckpoint: describeLegacyAnchorCheckpoint(legacyAnchor),
    evaluation, comparisonCompleted: evaluation.complete };
  if (!evaluation.complete || !evaluation.selectedPlanId) return keep('incomplete-comparison-original-retained',
    { ...info, status: 'partial' });
  const selected = plans.find(plan => plan.id === evaluation.selectedPlanId);
  if (!selected) throw new Error('Comparison selected an unknown program');
  if (selected.kind === 'anchor') {
    // Never activate the modeled anchor proxy in the real game.
    return keep('anchor-won-live-v365-retained', { ...info, status: 'complete', anchorRetained: true });
  }
  const selectionEvidence = assessSingleLayoutContractEvidence(evaluation, selected.id);
  const admissionInfo = { ...info, pointWinnerPlanId: selected.id, selectionEvidence,
    evidenceRejected: !selectionEvidence.supported };
  if (!selectionEvidence.supported) return keep('single-layout-evidence-not-supported-original-retained',
    { ...admissionInfo, status: 'complete' });
  const next = advancePlan(obs, selected, startPlan(obs, selected), ordinaryOptions);
  if (next.status !== 'continue' || !next.cardId) return keep('selected-program-cannot-start', { ...admissionInfo,
    status: next.status === 'unknown' ? 'partial' : 'invalid', ordinaryUnknown: next.status === 'unknown',
    actionAuthority: next.actionAuthority, ordinaryDelegation: next.ordinaryDelegation ?? null });
  if (!obs.legalCards.some(card => card.id === next.cardId)) throw new Error('Selected program root is illegal');
  const sameStartEvidence = assessSameStartContinuation(evaluation, selected.id, baseline.cardId, next.cardId);
  const activationInfo = { ...admissionInfo, sameStartEvidence, sameStartRejected: !sameStartEvidence.supported };
  if (!sameStartEvidence.supported) return keep('same-start-continuation-not-supported-original-retained',
    { ...activationInfo, status: 'complete' });
  runtime.active = { spec: selected, memory: next.memory, selectedAtPly: ply, board: obs.board };
  return { ...baseline, cardId: next.cardId, executablePlanning: { ...baseInfo,
    ...activationInfo, status: 'complete', source: 'executable-program', override: next.cardId !== baseline.cardId,
    reason: next.reason, programId: selected.id, spec: selected, memory: next.memory,
    actionAuthority: next.actionAuthority, ordinaryDelegation: next.ordinaryDelegation ?? null,
    delegatedToActualBaseline: next.actionAuthority === 'ordinary' && next.cardId === baseline.cardId && next.ordinaryDelegation?.source === 'actual-v365',
    selectedAtPly: ply, continued: false, wallMs: performance.now() - started } };
}
