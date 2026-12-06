import { newGameFromDeal, applyCall, playCard, assertGameIntegrity } from '../../../core/game';
import { observe, type PlayObservation } from '../../observation';
import { publicPlayKey } from '../../play-public-model';
import { cardingContextKey } from '../../defensive-attitude';
import { SEATS, sideOf, type GameState, type Hands, type Seat } from '../../../core/types';
import type { BiddingSystem } from '../../systems';
import { chooseDirectProxyCard } from '../shared/direct-proxy';
import { startPlan, advancePlan, type PlanSpec, type PlanMemory, type ActionAuthority, type OrdinaryChoiceResult } from '../planner/policies';
import { traceFingerprint } from './fingerprint';
import { canonical, normalizePublicProofObservation } from '../planner/route-core.mjs';
import { forkLegacyAnchor, inspectLegacyAnchorStore, advanceLegacyAnchor,
  type LegacyAnchorCheckpoint } from './legacy-anchor';
import type { LegacyPublicStore } from './legacy-public-long.mjs';

function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}
const digest = traceFingerprint;
const ids = (cards: { id: string }[]) => cards.map(card => card.id).sort().join(',');
const playCount = (obs: PlayObservation) => obs.completedTricks.length * 4 + obs.currentTrick.length;
const permittedFields = new Set(['board', 'phase', 'seat', 'actingSeat', 'vulnerability', 'auction', 'contract',
  'hand', 'actingHand', 'legalCards', 'dummy', 'currentTrick', 'completedTricks', 'tricksWon', 'handSizes', 'carding']);

/** Host guard: never accept a GameState, seed, real deal, score, or sampled-world marker as a strategy observation. */
export function assertObservationBoundary(obs: PlayObservation): void {
  check(obs.phase === 'play', 'Rollout requires a play observation');
  for (const field of Object.keys(obs)) check(permittedFields.has(field), 'Unexpected observation field: ' + field);
  check(SEATS.includes(obs.seat) && SEATS.includes(obs.actingSeat), 'Invalid observed seat');
  const declaring = sideOf(obs.actingSeat) === sideOf(obs.contract.declarer);
  check(obs.seat === (obs.actingSeat === obs.contract.dummy ? obs.contract.declarer : obs.actingSeat), 'Incorrect observation controller');
  if (!declaring) check(obs.seat === obs.actingSeat && ids(obs.hand) === ids(obs.actingHand), 'Defender may only see its own private hand');
  check(!obs.dummy || obs.dummy.seat === obs.contract.dummy, 'Incorrect public dummy');
  for (const card of [...obs.hand, ...obs.actingHand, ...obs.legalCards, ...(obs.dummy?.cards ?? [])]) {
    check(card.id === `${card.suit}${card.rank}`, 'Invalid observed card identity');
  }
}

/** Reconstruct from the public prefix plus hypothetical REMAINING cards only; no original state is accepted. */
export function rebuildFromPublic(obs: PlayObservation, remainingHands: Hands): GameState {
  assertObservationBoundary(obs);
  check(obs.auction.length > 0, 'Public auction is needed to reconstruct the contract');
  const played = [...obs.completedTricks.flatMap(trick => trick.plays), ...obs.currentTrick];
  const initial = Object.fromEntries(SEATS.map(seat => [seat,
    [...remainingHands[seat], ...played.filter(play => play.seat === seat).map(play => play.card)]
  ])) as Hands;
  let state = newGameFromDeal(obs.board, 'public-hypothesis-only', initial, obs.auction[0].seat, obs.vulnerability);
  for (const entry of obs.auction) state = applyCall(state, entry.seat, entry.call);
  for (const play of played) state = playCard(state, play.seat, play.card.id);
  assertGameIntegrity(state);
  check(state.phase === 'play', 'Reconstructed root must still be in play');
  const rebuilt = observe(state, obs.carding) as PlayObservation;
  check(publicPlayKey(rebuilt) === publicPlayKey(obs), 'Hypothesis does not reproduce the public root');
  check(ids(rebuilt.legalCards) === ids(obs.legalCards), 'Public root legal cards are inconsistent');
  check(cardingContextKey(rebuilt) === cardingContextKey(obs), 'Public carding context changed');
  check(JSON.stringify(rebuilt.completedTricks.map(trick => [trick.leader, trick.winner]))
    === JSON.stringify(obs.completedTricks.map(trick => [trick.leader, trick.winner])), 'Public trick metadata is inconsistent');
  return state;
}

export type RolloutModel = 'direct-public-proxy-with-executable-plan-v1' | 'observer-dds8-public-proxy-with-executable-plan-v4' | 'observer-dds8-with-mirrored-public-long-anchor-v7';
export interface RolloutProxyDecision {
  cardId: string | null; reason: string; support?: number; cacheHit?: boolean; policyKey?: string;
}
export interface AnchorContinuationTrace {
  version: 'mirrored-public-long-anchor-transition-v1';
  kind: 'exact-mirrored-root' | 'observer-formal-legacy-continuation';
  rootCheckpointId: string; beforeCheckpointId: string; afterCheckpointId: string;
  formalSource: 'actual-B-longSuitPlanning.formalCardId' | 'observer-owned-dds8';
  formalCardId: string; selectedCardId: string; publicDiagnostic: Record<string, unknown>;
  publicStateAfter: ReturnType<typeof inspectLegacyAnchorStore>['publicState'];
  observerFormal?: RolloutProxyDecision;
}
export interface RolloutOptions {
  /** Absolute deadline in the SAME monotonic clock as now; default now is performance.now(). */
  deadlineMs: number;
  now?: () => number;
  system?: BiddingSystem;
  /** An actual public-plan continuation memory, never a world-specific strategy state. */
  memory?: PlanMemory;
  /** Comparison-local actor-observation-only policy; null makes the whole simulation unknown. */
  proxyPolicy?: (obs: PlayObservation) => RolloutProxyDecision;
  /** POST current B-root public mirror; private full cache is forked per anchor world. */
  legacyAnchor?: LegacyAnchorCheckpoint;
}
export interface PublicTransition {
  ply: number;
  actor: Seat;
  controller: Seat;
  role: 'declarer' | 'defender';
  cardId: string;
  observationDigest: string;
  planStatus: 'continue' | 'done' | 'invalid' | 'proxy' | 'legacy-anchor';
  reason: string;
  proxySupport?: { support: number; cacheHit: boolean; policyKey: string };
  actionAuthority?: ActionAuthority | 'legacy-anchor'; ordinaryDelegation?: OrdinaryChoiceResult;
  anchorContinuation?: AnchorContinuationTrace;
  observerInvocations?: Array<{cardId:string|null;reason:string;support?:number;cacheHit?:boolean;policyKey?:string}>;
}
export interface RolloutOutcome {
  complete: boolean;
  made: boolean | null;
  score: number | null;
  tricks: number | null;
  /** Number of simulated continuation actions; totalPlies includes the already public prefix. */
  plies: number;
  totalPlies: number;
  publicTransitions: PublicTransition[];
  traceDigest: string;
  doneReason: 'full-52' | 'deadline-unknown' | 'observer-policy-unknown';
  unknownProxyReason?: string;
  uncommittedObserverInvocations?: PublicTransition['observerInvocations'];
  finalMemory: PlanMemory | null;
  anchorRootMemoryOnly?: boolean;
  legacyAnchorFinalState?: { checkpointId: string; publicState: ReturnType<typeof inspectLegacyAnchorStore>['publicState'] };
  uncommittedAnchorContinuation?: AnchorContinuationTrace;
  planStoppedReason: string | null;
  model: RolloutModel;
}

/**
 * Surrogate model, NOT the actual original defense/advisor. Each actor receives
 * only observe(state, original public carding context). In particular defenders
 * never receive partner private cards. advancePlan receives neither state,
 * sample identity, sample hands, nor leaf scores. An optional observer-owned DDS
 * proxy samples only from that actor observation; full-52 play remains the utility.
 */
export function simulatePlan(obs: PlayObservation, remainingHands: Hands, spec: PlanSpec, options: RolloutOptions): RolloutOutcome {
  const now = options.now ?? (() => performance.now());
  const system = options.system ?? 'two-over-one';
  const model: RolloutModel = options.legacyAnchor ? 'observer-dds8-with-mirrored-public-long-anchor-v7'
    : options.proxyPolicy ? 'observer-dds8-public-proxy-with-executable-plan-v4' : 'direct-public-proxy-with-executable-plan-v1';
  let unknownProxyReason: string | undefined;
  let pendingObserverInvocations: NonNullable<PublicTransition['observerInvocations']> = [];
  check(Number.isFinite(options.deadlineMs), 'A finite absolute monotonic deadline is required');
  assertObservationBoundary(obs);
  check(obs.contract.strain === 'NT' && obs.dummy && sideOf(obs.actingSeat) === sideOf(obs.contract.declarer),
    'Candidate rollout is scoped to dummy-visible NT declarer decisions');
  const prefixPlies = playCount(obs);
  const transitions: PublicTransition[] = [];
  let memory: PlanMemory | null = null;
  let planStoppedReason: string | null = null;
  let legacyStore: LegacyPublicStore | null = null;
  let legacyAnchorFinalState: RolloutOutcome['legacyAnchorFinalState'];
  let pendingAnchorContinuation: AnchorContinuationTrace | undefined;
  const outcome = (complete: boolean, state?: GameState): RolloutOutcome => {
    const result = complete ? state!.result! : null;
    return {
      complete, made: result ? result.declarerTricks >= obs.contract.level + 6 : null,
      score: result ? result.breakdown.total : null, tricks: result ? result.declarerTricks : null,
      plies: transitions.length, totalPlies: prefixPlies + transitions.length,
      publicTransitions: transitions, traceDigest: digest(transitions),
      doneReason: complete ? 'full-52' : unknownProxyReason ? 'observer-policy-unknown' : 'deadline-unknown',
      ...(unknownProxyReason ? { unknownProxyReason } : {}), finalMemory: memory,
      ...(pendingObserverInvocations.length ? { uncommittedObserverInvocations: structuredClone(pendingObserverInvocations) } : {}),
      ...(legacyStore ? { anchorRootMemoryOnly: true, legacyAnchorFinalState } : {}),
      ...(pendingAnchorContinuation ? { uncommittedAnchorContinuation: structuredClone(pendingAnchorContinuation) } : {}),
      planStoppedReason, model
    };
  };
  if (now() >= options.deadlineMs) return outcome(false);
  let state = rebuildFromPublic(obs, remainingHands);
  if (now() >= options.deadlineMs) return outcome(false);
  const initialObs = observe(state, obs.carding) as PlayObservation;
  const plan = structuredClone(spec);
  memory = options.memory ? structuredClone(options.memory) : startPlan(initialObs, plan);
  let active = true;
  if (plan.kind === 'anchor' && options.legacyAnchor) {
    check(options.proxyPolicy, 'Mirrored legacy anchor needs an observer formal policy');
    check(canonical(normalizePublicProofObservation(initialObs)) === canonical(options.legacyAnchor.rootObservation),
      'Mirrored checkpoint observation does not match this public root');
    check(options.legacyAnchor.rootCardId === plan.anchorCardId, 'Mirrored checkpoint root is not the original anchor');
    legacyStore = forkLegacyAnchor(options.legacyAnchor);
    const initial = inspectLegacyAnchorStore(legacyStore);
    legacyAnchorFinalState = { checkpointId: initial.checkpointId, publicState: initial.publicState };
  }
  while (state.phase === 'play') {
    if (now() >= options.deadlineMs) return outcome(false);
    const actorObs = observe(state, obs.carding) as PlayObservation;
    pendingObserverInvocations = []; pendingAnchorContinuation = undefined;
    const invokeObserver = () => {
      const selected = options.proxyPolicy!(actorObs);
      pendingObserverInvocations.push({ ...selected });
      return selected;
    };
    assertObservationBoundary(actorObs);
    const declaring = sideOf(actorObs.actingSeat) === sideOf(actorObs.contract.declarer);
    let cardId: string | null = null;
    let status: PublicTransition['planStatus'] = 'proxy';
    let reason = declaring ? 'ordinary shared direct proxy after plan' : 'ordinary shared direct defense proxy';
    let proxySupport: PublicTransition['proxySupport'];
    let actionAuthority: NonNullable<PublicTransition['actionAuthority']> = 'ordinary';
    let ordinaryDelegation: OrdinaryChoiceResult | undefined;
    let anchorContinuation: AnchorContinuationTrace | undefined;
    // The anchor owns a fork of the POST-B-root mirror. The copied selector
    // is NOT called again at root. Native observer formal and legacy final
    // choice remain distinct audit records on every later declaring turn.
    if (legacyStore && declaring) {
      const before = inspectLegacyAnchorStore(legacyStore);
      let formalCardId: string, selectedCardId: string, publicDiagnostic: Record<string, unknown>;
      let observerFormal: RolloutProxyDecision | undefined;
      if (transitions.length === 0) {
        const rootStep = advancePlan(actorObs, plan, memory!);
        check(rootStep.status === 'continue' && rootStep.cardId === plan.anchorCardId, 'Modeled root must execute exact B card');
        memory = rootStep.memory;
        formalCardId = options.legacyAnchor!.formalCardId; selectedCardId = plan.anchorCardId;
        publicDiagnostic = structuredClone(options.legacyAnchor!.publicDiagnostic);
      } else {
        observerFormal = invokeObserver();
        if (observerFormal.cardId === null) { unknownProxyReason = observerFormal.reason; return outcome(false); }
        if (now() >= options.deadlineMs) return outcome(false);
        formalCardId = observerFormal.cardId;
        const selected = advanceLegacyAnchor(actorObs, formalCardId, legacyStore);
        selectedCardId = selected.cardId; publicDiagnostic = selected.longSuitPlanning;
      }
      const after = inspectLegacyAnchorStore(legacyStore);
      legacyAnchorFinalState = { checkpointId: after.checkpointId, publicState: after.publicState };
      anchorContinuation = { version: 'mirrored-public-long-anchor-transition-v1',
        kind: transitions.length === 0 ? 'exact-mirrored-root' : 'observer-formal-legacy-continuation',
        rootCheckpointId: options.legacyAnchor!.checkpointId, beforeCheckpointId: before.checkpointId, afterCheckpointId: after.checkpointId,
        formalSource: transitions.length === 0 ? 'actual-B-longSuitPlanning.formalCardId' : 'observer-owned-dds8',
        formalCardId, selectedCardId, publicDiagnostic: structuredClone(publicDiagnostic), publicStateAfter: after.publicState,
        ...(observerFormal ? { observerFormal: { ...observerFormal } } : {}) };
      pendingAnchorContinuation = anchorContinuation;
      if (now() >= options.deadlineMs) return outcome(false);
      cardId = selectedCardId; status = 'legacy-anchor'; actionAuthority = 'legacy-anchor';
      reason = transitions.length === 0 ? 'exact-B-root-from-post-root-public-mirror' : 'observer-formal-then-exact-public-long-selector';
    }
    // The modeled anchor commits only its exact original root card. Subsequent
    // declaring turns use the observer proxy, never V2 anchor advancePlan's
    // cheaper direct tail. Explicit V2 resource rules remain unchanged; active
    // ordinary turns delegate lazily to this actor's observer-owned policy.
    if (!legacyStore && declaring && active && options.proxyPolicy && plan.kind === 'anchor' && transitions.length > 0) {
      active = false; planStoppedReason = 'anchor-root-followed-by-observer-owned-proxy';
    }
    if (!legacyStore && declaring && active) {
      const step = advancePlan(actorObs, plan, memory!, { ordinaryChoice: options.proxyPolicy
        ? () => ({ ...invokeObserver(), source: 'observer-owned-dds8' as const }) : undefined });
      // Unknown means no action/memory commitment, not invalidation plus a guess.
      if (step.status === 'unknown') { unknownProxyReason = step.reason; return outcome(false); }
      memory = step.memory;
      actionAuthority = step.actionAuthority ?? 'ordinary';
      ordinaryDelegation = step.ordinaryDelegation;
      if (step.actionAuthority === 'ordinary' && step.ordinaryDelegation?.source === 'observer-owned-dds8') {
        const delegated = step.ordinaryDelegation;
        proxySupport = { support: delegated.support ?? 0, cacheHit: delegated.cacheHit ?? false, policyKey: delegated.policyKey ?? '' };
      }
      status = step.status;
      reason = step.reason;
      if (step.status !== 'continue') {
        active = false;
        planStoppedReason = step.reason;
      }
      cardId = step.cardId;
      if (options.proxyPolicy && plan.kind === 'anchor' && transitions.length === 0)
        check(cardId === plan.anchorCardId, 'Modeled anchor must execute its exact original root card');
    }
    if (cardId === null) {
      if (options.proxyPolicy) {
        const selected = invokeObserver();
        if (selected.cardId === null) { unknownProxyReason = selected.reason; return outcome(false); }
        cardId = selected.cardId; actionAuthority = 'ordinary';
        ordinaryDelegation = { ...selected, source: 'observer-owned-dds8' };
        reason = status === 'done' || status === 'invalid' ? `${reason}; ${selected.reason}` : selected.reason;
        proxySupport = { support: selected.support ?? 0, cacheHit: selected.cacheHit ?? false, policyKey: selected.policyKey ?? '' };
      } else cardId = chooseDirectProxyCard(actorObs, system).id;
    }
    check(actorObs.legalCards.some(card => card.id === cardId), 'Executable plan/proxy selected an illegal card');
    if (now() >= options.deadlineMs) return outcome(false);
    const transition: PublicTransition = {
      ply: prefixPlies + transitions.length, actor: actorObs.actingSeat, controller: actorObs.seat,
      role: declaring ? 'declarer' : 'defender', cardId,
      observationDigest: digest([publicPlayKey(actorObs), cardingContextKey(actorObs)]),
      planStatus: status, reason, actionAuthority, ...(anchorContinuation ? { anchorContinuation } : {}),
      ...(ordinaryDelegation ? { ordinaryDelegation } : {}), ...(proxySupport ? { proxySupport } : {}),
      ...(pendingObserverInvocations.length ? { observerInvocations: structuredClone(pendingObserverInvocations) } : {})
    };
    state = playCard(state, actorObs.actingSeat, cardId);
    transitions.push(transition);
    pendingObserverInvocations = []; pendingAnchorContinuation = undefined;
    if (now() >= options.deadlineMs) return outcome(false);
  }
  assertGameIntegrity(state);
  check(state.phase === 'complete' && state.claim === null && state.result && state.contract, 'Rollout must finish naturally');
  const played = state.actions.filter(action => action.kind === 'play');
  check(played.length === 52 && state.completedTricks.length === 13 && SEATS.every(seat => state.hands[seat].length === 0),
    'Rollout did not account for all 52 physical cards');
  check(new Set(played.map(action => action.kind === 'play' ? action.cardId : '')).size === 52, 'Rollout repeated a physical card');
  return outcome(true, state);
}

/** Standard duplicate bridge IMP conversion, applied to EACH paired world before summing. */
export function scoreIMP(delta: number): number {
  const thresholds = [20, 50, 90, 130, 170, 220, 270, 320, 370, 430, 500, 600, 750, 900,
    1100, 1300, 1500, 1750, 2000, 2250, 2500, 3000, 3500, 4000];
  let value = 0;
  while (value < thresholds.length && Math.abs(delta) >= thresholds[value]) value++;
  return Math.sign(delta) * value;
}
export interface PlanEvaluation {
  planId: string;
  outcomes: RolloutOutcome[];
  /** Null until the ENTIRE requested candidate x world comparison has completed. */
  metrics: { madeCount: number; pairedIMP: number; scoreSum: number; trickSum: number } | null;
}
export interface PairedEvaluation {
  complete: boolean;
  requestedWorldCount: number;
  completedWorldCount: number;
  requestedSimulationCount: number;
  simulationCount: number;
  terminalSimulationCount: number;
  anchorPlanId: string;
  selectedPlanId: string | null;
  perPlan: PlanEvaluation[];
  doneReason: 'complete-paired-comparison' | 'deadline-unknown';
  model: RolloutModel;
}

/**
 * All plans use the exact same supplied worlds, without resampling. World-major,
 * fixed code-point plan-ID order makes deadlines reproducible. A partial batch
 * is unknown, never a loss; no winner/metrics are committed for a partial result.
 * External host keeps the core anchor on unknown and enforces its hard abort.
 */
export function evaluatePairedPlans(obs: PlayObservation, worlds: readonly Hands[], plans: readonly PlanSpec[],
  anchorPlanId: string, options: Omit<RolloutOptions, 'memory'>): PairedEvaluation {
  check(worlds.length > 0 && plans.length > 0, 'A nonempty fixed paired sample and candidate set are required');
  check(new Set(plans.map(plan => plan.id)).size === plans.length, 'Plan identifiers must be unique');
  check(plans.some(plan => plan.id === anchorPlanId), 'Anchor plan is required');
  const ordered = [...plans].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const perPlan: PlanEvaluation[] = ordered.map(plan => ({ planId: plan.id, outcomes: [], metrics: null }));
  const result: PairedEvaluation = {
    complete: false, requestedWorldCount: worlds.length, completedWorldCount: 0,
    requestedSimulationCount: worlds.length * plans.length, simulationCount: 0, terminalSimulationCount: 0,
    anchorPlanId, selectedPlanId: null, perPlan, doneReason: 'deadline-unknown',
    model: options.legacyAnchor ? 'observer-dds8-with-mirrored-public-long-anchor-v7'
      : options.proxyPolicy ? 'observer-dds8-public-proxy-with-executable-plan-v4' : 'direct-public-proxy-with-executable-plan-v1'
  };
  const now = options.now ?? (() => performance.now());
  // Ignore unexpected JS-only option keys: a continuation memory belongs to one
  // plan and may never be copied into every newly proposed paired candidate.
  const rolloutOptions: RolloutOptions = { deadlineMs: options.deadlineMs, now, system: options.system, proxyPolicy: options.proxyPolicy, legacyAnchor: options.legacyAnchor };
  for (const hands of worlds) {
    for (let index = 0; index < ordered.length; index++) {
      const outcome = simulatePlan(obs, hands, ordered[index], rolloutOptions);
      result.simulationCount++;
      perPlan[index].outcomes.push(outcome);
      if (!outcome.complete) return result;
      result.terminalSimulationCount++;
    }
    result.completedWorldCount++;
  }
  if (now() >= options.deadlineMs) return result;
  const anchor = perPlan.find(plan => plan.planId === anchorPlanId)!;
  for (const plan of perPlan) {
    plan.metrics = {
      madeCount: plan.outcomes.reduce((sum, row) => sum + Number(row.made), 0),
      pairedIMP: plan.outcomes.reduce((sum, row, index) => sum + scoreIMP(row.score! - anchor.outcomes[index].score!), 0),
      scoreSum: plan.outcomes.reduce((sum, row) => sum + row.score!, 0),
      trickSum: plan.outcomes.reduce((sum, row) => sum + row.tricks!, 0)
    };
  }
  const metrics = (plan: PlanEvaluation) => [plan.metrics!.madeCount, plan.metrics!.pairedIMP, plan.metrics!.scoreSum, plan.metrics!.trickSum];
  const beats = (first: PlanEvaluation, second: PlanEvaluation) => {
    const a = metrics(first), b = metrics(second);
    for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return a[index] > b[index];
    return false;
  };
  let best = anchor;
  for (const candidate of perPlan) if (beats(candidate, best)) best = candidate;
  if (now() >= options.deadlineMs) {
    for (const plan of perPlan) plan.metrics = null;
    return result;
  }
  result.selectedPlanId = best.planId;
  result.complete = true;
  result.doneReason = 'complete-paired-comparison';
  return result;
}
