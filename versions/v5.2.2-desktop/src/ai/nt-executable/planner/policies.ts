/** Executable, serializable public programs. No layout, board or outcome lookup. */
import type { PlayObservation } from '../../observation';
import { sideOf, type Seat, type Suit } from '../../../core/types';
import { chooseDirectSafetyCard } from '../shared/fast-play';
import {
  canonical, candidates, choose, historyKeys, normalizePublicProofObservation,
  prefix, publicFacts, publicPlays, reception, registerTransfer, directCashCount,
  type Route, type Transfer,
} from './route-core.mjs';
import { proveConnectedCashout } from './connected-cashout.mjs';
import { activeTargetCash, reserveControlAction, reserveControlSpecs, type ProgramStage } from './reserve-control';

export interface PlanSpec {
  version: 'nt-executable-program-v2'; id: string; kind: 'anchor' | 'long-suit';
  anchorCardId: string; rootIdentity: string; rootHistory: string[];
  rootHands: Partial<Record<Seat, string[]>>;
  suit?: Suit; longSeat?: Seat; mode?: 'cash-first' | 'reserve-control';
  resources?: {
    targetCardIds: string[]; entryIds: string[]; entryLeadIds: string[];
    publicControlIds: string[]; conditionalSetupLosers: number;
    gapCardIds?: string[]; reservedMasterId?: string; establishmentCardIds?: string[];
    projectedLongWinners: number; assumptions: string[]; risks: string[];
  };
}

export type ActionAuthority = 'planned' | 'ordinary';
export interface OrdinaryChoiceResult {
  cardId: string | null; source: 'actual-v365' | 'observer-owned-dds8' | 'legacy-direct'; reason: string;
  support?: number; cacheHit?: boolean; policyKey?: string;
}
export interface AdvancePlanOptions { ordinaryChoice?: () => OrdinaryChoiceResult }
export interface PlanMemory {
  version: 'nt-executable-program-v2'; specId: string;
  history: string[]; knownHands: Partial<Record<Seat, string[]>>;
  expected: { seat: Seat; cardId: string } | null;
  pendingTransfer: Transfer | null;
  stage?: ProgramStage; setupConcessionsUsed?: number;
  lastActionAuthority?: ActionAuthority; lastOrdinaryDelegation?: OrdinaryChoiceResult;
  status: 'continue' | 'done' | 'invalid'; reason: string;
}
export interface PlanStep {
  cardId: string | null; memory: PlanMemory;
  status: 'continue' | 'done' | 'invalid' | 'unknown'; reason: string;
  actionAuthority: ActionAuthority | null; ordinaryDelegation?: OrdinaryChoiceResult;
}

function scope(o: PlayObservation): boolean {
  return o.contract.strain === 'NT' && o.dummy !== null &&
    o.seat === o.contract.declarer && [o.seat, o.contract.dummy].includes(o.actingSeat);
}
function knownHands(o: PlayObservation): Partial<Record<Seat, string[]>> {
  return Object.fromEntries([[o.seat, o.hand.map(c => c.id).sort()],
    ...(o.dummy ? [[o.dummy.seat, o.dummy.cards.map(c => c.id).sort()]] : [])]);
}
function identity(o: PlayObservation): string {
  return canonical([o.seat, o.contract, o.vulnerability, o.auction]);
}
function remainingResourcesMatch(o: PlayObservation, before: Partial<Record<Seat, string[]>>, addedFrom: number): boolean {
  const added = publicPlays(o).slice(addedFrom), now = knownHands(o);
  return Object.entries(before).every(([seat, cards]) => {
    const used = new Set(added.filter(p => p.seat === seat).map(p => p.card.id));
    return canonical((cards ?? []).filter(id => !used.has(id)).sort()) === canonical(now[seat as Seat]);
  });
}
function rootSpec(o: PlayObservation, anchorCardId: string): PlanSpec {
  return { version: 'nt-executable-program-v2', id: 'anchor', kind: 'anchor', anchorCardId,
    rootIdentity: identity(o), rootHistory: historyKeys(o), rootHands: knownHands(o) };
}

/** Anchor plus at most two structurally ranked routes; no DDS action filter. */
export function proposePlans(obs: PlayObservation, anchorCardId: string): PlanSpec[] {
  const o = normalizePublicProofObservation(obs);
  if (!o.legalCards.some(c => c.id === anchorCardId)) throw new Error('Legal root anchor required');
  const anchor = rootSpec(o, anchorCardId), result = [anchor];
  if (!scope(o) || o.completedTricks.length >= 8 || o.tricksWon[sideOf(o.seat)] >= o.contract.level + 6) return result;
  // A sufficient public certificate protects the original root recommendation.
  // Unknown is not a claim that the contract cannot be cashed.
  if (proveConnectedCashout(o, anchorCardId).status === 'proven') return result;
  const f = publicFacts(o), cash: PlanSpec[] = [];
  if (!o.currentTrick.length && directCashCount(o, f) >= o.contract.level + 6 - o.tricksWon[sideOf(o.seat)]) return result;
  for (const r of candidates(o, f, null)) {
    const action = choose(o, f, r, anchorCardId);
    if (action?.kind === 'contract-cash-priority') return [anchor];
    if (!action) continue;
    cash.push({ ...anchor, id: `long-suit:cash-first:${r.suit}:${r.longSeat}:${anchor.rootHistory.length}`,
      kind: 'long-suit', mode: 'cash-first', suit: r.suit, longSeat: r.longSeat,
      resources: { targetCardIds: [...r.L, ...r.S].map(c => c.id),
        entryIds: r.entries.map(e => e.cardId), entryLeadIds: r.entries.map(e => e.leadId),
        publicControlIds: r.publicMasters.map(c => c.id), conditionalSetupLosers: r.setupLosers,
        projectedLongWinners: r.projectedLongWinners, assumptions: [...r.assumptions], risks: [...r.risks] } });
  }
  const reserves = reserveControlSpecs(o, anchor);
  if (cash.length) {
    result.push(cash[0]);
    const variant = reserves.find(r => r.suit === cash[0].suit && r.longSeat === cash[0].longSeat);
    if (variant) result.push(variant);
    else if (cash[1]) result.push(cash[1]);
  } else if (reserves.length) result.push(reserves[0]);
  return result;
}

export function startPlan(obs: PlayObservation, spec: PlanSpec): PlanMemory {
  const o = normalizePublicProofObservation(obs);
  const valid = spec.version === 'nt-executable-program-v2' && spec.rootIdentity === identity(o) &&
    canonical(spec.rootHistory) === canonical(historyKeys(o)) &&
    canonical(spec.rootHands) === canonical(knownHands(o)) &&
    o.legalCards.some(c => c.id === spec.anchorCardId) &&
    (spec.kind === 'anchor' || (scope(o) && o.completedTricks.length < 8 &&
      (spec.mode === 'reserve-control'
        ? reserveControlSpecs(o, rootSpec(o, spec.anchorCardId)).some(r => r.id === spec.id)
        : candidates(o, publicFacts(o), null).some(r => r.suit === spec.suit && r.longSeat === spec.longSeat))));
  return { version: 'nt-executable-program-v2', specId: spec.id, history: historyKeys(o),
    knownHands: knownHands(o), expected: null, pendingTransfer: null,
    stage: spec.mode === 'reserve-control' ? 'establish-gap' : undefined, setupConcessionsUsed: 0,
    status: valid ? 'continue' : 'invalid', reason: valid ? 'root-program-ready' : 'root-program-observation-mismatch' };
}

/** The live path and every modeled continuation must call this exact function. */
export function advancePlan(obs: PlayObservation, spec: PlanSpec, memory: PlanMemory, options: AdvancePlanOptions = {}): PlanStep {
  const o = normalizePublicProofObservation(obs), h = historyKeys(o);
  let ordinaryDelegation: OrdinaryChoiceResult | undefined;
  const stop = (status: 'done' | 'invalid', reason: string): PlanStep => ({ cardId: null,
    memory: { ...structuredClone(memory), status, reason, pendingTransfer: null }, status, reason,
    actionAuthority: null, ...(ordinaryDelegation ? { ordinaryDelegation: structuredClone(ordinaryDelegation) } : {}) });
  if (memory.status !== 'continue') return stop(memory.status, memory.reason);
  if (memory.specId !== spec.id || memory.version !== spec.version) return stop('invalid', 'program-memory-identity-mismatch');
  if (spec.rootIdentity !== identity(o) || !prefix(spec.rootHistory, h) || !prefix(memory.history, h))
    return stop('invalid', 'not-public-program-history-successor');
  if (!scope(o)) return stop('invalid', 'outside-dummy-visible-nt-declarer-scope');
  if (o.tricksWon[sideOf(o.seat)] >= o.contract.level + 6) return stop('done', 'contract-target-reached');
  if (!remainingResourcesMatch(o, memory.knownHands, memory.history.length)) return stop('invalid', 'known-public-resource-mismatch');
  if (memory.expected && h.length > memory.history.length &&
      h[memory.history.length] !== `${memory.expected.seat}:${memory.expected.cardId}`)
    return stop('invalid', 'previous-program-action-not-executed');
  // Repeated evaluation before execution is deterministic and does not advance memory.
  if (memory.expected && h.length === memory.history.length) return {
    cardId: memory.expected.cardId, memory: structuredClone(memory), status: 'continue', reason: memory.reason,
    actionAuthority: memory.lastActionAuthority ?? 'planned',
    ...(memory.lastOrdinaryDelegation ? { ordinaryDelegation: structuredClone(memory.lastOrdinaryDelegation) } : {}),
  };
  if (spec.kind === 'long-suit' && (spec.suit === undefined || spec.longSeat === undefined))
    return stop('invalid', 'missing-route-parameters');
  const proxy = (): string => chooseDirectSafetyCard(obs).id;
  const isRoot = h.length === spec.rootHistory.length;
  const fallbackId = isRoot ? spec.anchorCardId : proxy();
  if (!o.legalCards.some(c => c.id === fallbackId)) return stop('invalid', 'fallback-card-illegal');
  // Retain the old direct preference for explicit choose() branches. Delegation
  // is lazy and only replaces structurally ordinary fallback, not plan ranking.
  const ordinary = (): OrdinaryChoiceResult => {
    ordinaryDelegation ??= options.ordinaryChoice?.() ?? { cardId: fallbackId,
      source: 'legacy-direct', reason: 'legacy-direct-safety-fallback' };
    if (ordinaryDelegation.cardId !== null && !o.legalCards.some(c => c.id === ordinaryDelegation!.cardId))
      throw new Error('Ordinary delegate selected an illegal card');
    return ordinaryDelegation;
  };
  const ordinaryUnknown = (delegated: OrdinaryChoiceResult): PlanStep => ({
    cardId: null, memory: structuredClone(memory), status: 'unknown',
    reason: delegated.reason, actionAuthority: 'ordinary', ordinaryDelegation: structuredClone(delegated),
  });
  const currentOrdinary = (): OrdinaryChoiceResult | undefined => ordinaryDelegation;
  let ordinaryNeeded = spec.kind === 'anchor' && !isRoot;
  let actionAuthority: ActionAuthority = 'planned';
  let cardId = fallbackId, reason = isRoot ? 'root-original-anchor' : 'direct-safety-modeling-proxy';
  let pendingTransfer: Transfer | null = null;
  let stage = memory.stage, setupConcessionsUsed = memory.setupConcessionsUsed ?? 0;
  if (spec.kind === 'long-suit') {
    const f = publicFacts(o), transfer = reception(o, f, memory.pendingTransfer);
    setupConcessionsUsed = o.completedTricks.slice(Math.floor(spec.rootHistory.length / 4))
      .filter(t => t.plays[0].card.suit === spec.suit && sideOf(t.winner) !== sideOf(o.seat)).length;
    if (setupConcessionsUsed > (spec.resources?.conditionalSetupLosers ?? 0))
      return stop('invalid', 'frozen-target-setup-concession-budget-exceeded');
    if (!o.currentTrick.length && directCashCount(o, f) >= o.contract.level + 6 - o.tricksWon[sideOf(o.seat)])
      return stop('done', 'public-direct-cashes-cover-contract');
    if (transfer.status === 'invalidated') return stop('invalid', transfer.reason ?? 'named-transfer-invalid');
    if (transfer.status === 'execute-named-reception') {
      cardId = transfer.cardId!; reason = transfer.reason!;
    } else {
      const longCards = f.hands[spec.longSeat!]?.filter(c => c.suit === spec.suit) ?? [];
      if (!longCards.length) return stop('done', 'target-long-hand-suit-exhausted');
      if (spec.mode === 'reserve-control') {
        const phase = reserveControlAction(o, f, spec, fallbackId, ordinary); stage = phase.stage;
        const resolvedOrdinary = currentOrdinary();
        if (resolvedOrdinary?.cardId === null) return ordinaryUnknown(resolvedOrdinary);
        if (phase.invalid) return stop('invalid', phase.invalid);
        if (setupConcessionsUsed && phase.stage === 'establish-gap')
          return stop('invalid', 'setup-round-lost-without-removing-planned-gap-control');
        if (phase.action?.kind === 'concede-exposed-gap' &&
            setupConcessionsUsed >= (spec.resources?.conditionalSetupLosers ?? 0))
          return stop('invalid', 'exposed-gap-concession-would-exceed-frozen-setup-budget');
        if (phase.action) { cardId = phase.action.cardId; reason = phase.action.reason; }
        else { ordinaryNeeded = true; reason = 'retain-reserve-phase-with-delegated-ordinary-action'; }
      } else {
        // Current safe long-hand cash has no future entry obligation. Test this
        // phase before inception-style route admission, which may now be false.
        const safeCash = !isRoot ? activeTargetCash(o, f, spec) : null;
        if (safeCash) { cardId = safeCash.cardId; reason = safeCash.reason; stage = 'cash-long'; }
        else {
          const r: Route | undefined = candidates(o, f, isRoot ? null : { suit: spec.suit!, longSeat: spec.longSeat! })
            .find(route => route.suit === spec.suit && route.longSeat === spec.longSeat);
          if (!r) return stop('invalid', 'target-route-premise-entry-or-loss-budget-no-longer-supported');
          const action = choose(o, f, r, fallbackId);
          if (action?.kind === 'contract-cash-priority') return stop('done', 'public-direct-cashes-cover-contract');
          if (action && ['knock-out-single-master', 'conditional-length-establishment'].includes(action.kind) &&
              setupConcessionsUsed >= (spec.resources?.conditionalSetupLosers ?? 0))
            return stop('invalid', 'frozen-target-setup-concession-budget-exhausted');
          if (action) {
            cardId = action.cardId; reason = action.reason;
            pendingTransfer = registerTransfer(o, f, r, action, spec.id);
          } else { ordinaryNeeded = true; reason = 'retain-target-with-delegated-ordinary-action'; }
        }
      }
    }
  }
  if (ordinaryNeeded) {
    const delegated = ordinary();
    if (delegated.cardId === null) return ordinaryUnknown(delegated);
    cardId = delegated.cardId; actionAuthority = 'ordinary';
    reason = `ordinary-delegation:${delegated.source}:${delegated.reason}`;
  }
  if (!o.legalCards.some(c => c.id === cardId)) return stop('invalid', 'program-card-illegal');
  const committedOrdinary = currentOrdinary();
  const next: PlanMemory = { version: 'nt-executable-program-v2', specId: spec.id, history: [...h],
    knownHands: knownHands(o), expected: { seat: o.actingSeat, cardId }, pendingTransfer,
    stage, setupConcessionsUsed, lastActionAuthority: actionAuthority,
    ...(committedOrdinary ? { lastOrdinaryDelegation: structuredClone(committedOrdinary) } : {}),
    status: 'continue', reason };
  return { cardId, memory: next, status: 'continue', reason, actionAuthority,
    ...(committedOrdinary ? { ordinaryDelegation: structuredClone(committedOrdinary) } : {}) };
}
