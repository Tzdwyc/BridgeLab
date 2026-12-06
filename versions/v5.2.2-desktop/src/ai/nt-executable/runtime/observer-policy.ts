import { normalizeResult } from '../../../analysis/adapter';
import { sampledPosition, assertAtomicEvaluation, type RuntimeEngine, type SampleEvaluation } from '../../play-advisor-core';
import { sampleDealsPrefix, samplePhysicalDealsPrefix, CONSTRAINED_EMPTY } from './stream-prefix-sampler';
import type { PlayObservation } from '../../observation';
import type { BiddingSystem } from '../../systems';
import { sendAttitude } from '../../defensive-attitude';
import { SEATS, sideOf } from '../../../core/types';
import { chooseDirectProxyCard } from '../shared/direct-proxy';
import { canonical, normalizePublicProofObservation } from '../planner/route-core.mjs';
import { assertObservationBoundary } from './rollout';
import { traceFingerprint } from './fingerprint';

export interface ObserverDecision {
  cardId: string | null; reason: string; support: number; cacheHit: boolean; policyKey: string;
  source: 'observer-owned-dds8'; status: 'complete' | 'unknown';
}
export interface ObserverDecisionAudit {
  key: string; support: number; requestedSupport: number; status: 'complete' | 'unknown' | 'structural-error';
  cardId: string | null; formalCardId: string | null; preferredCardId: string | null;
  legalCardIds: string[]; evaluations: Array<{ candidates: Array<{ cardId: string; declarerTricks: number }> }>;
  sampleFingerprints: string[]; sampleSource: string; reason: string;
}
export interface ObserverPolicyStats {
  observerCalls: number; cacheHits: number; ddsSolves: number;
  /** Completed decisions by actual equal support, including cache hits. */
  fullSupport: number; oneSupport: number; forcedChoices: number; empty: number; incomplete: number;
  /** Completed actions by actual support 0..8, including cache hits; 0 is forced only. */
  supportDistribution: number[];
  runtimeErrors: number; structuralErrors: number; physicalFallbacks: number;
  decisions: ObserverDecisionAudit[];
}

/** Create exactly once per paired comparison. No cross-comparison/real-game cache. */
export function createObserverPolicy(engine: RuntimeEngine, options: {
  deadlineMs: number; now?: () => number; system?: BiddingSystem;
}): { policy: (obs: PlayObservation) => ObserverDecision; stats: ObserverPolicyStats } {
  if (!Number.isFinite(options.deadlineMs)) throw new Error('Observer policy requires a finite deadline');
  const now = options.now ?? (() => performance.now()), system = options.system ?? 'two-over-one';
  const cache = new Map<string, ObserverDecision>();
  const ledger = new Map<string, number>();
  const stats: ObserverPolicyStats = { observerCalls: 0, cacheHits: 0, ddsSolves: 0,
    fullSupport: 0, oneSupport: 0, forcedChoices: 0, empty: 0, incomplete: 0, runtimeErrors: 0,
    structuralErrors: 0, physicalFallbacks: 0, supportDistribution: Array(9).fill(0), decisions: [] };
  const completeSupport = (support: number): void => {
    if (!Number.isInteger(support) || support < 0 || support > 8) throw new Error('Observer support outside 0..8');
    stats.supportDistribution[support]++;
    if (support === 8) stats.fullSupport++; else if (support === 1) stats.oneSupport++;
  };
  const policy = (input: PlayObservation): ObserverDecision => {
    stats.observerCalls++;
    // Validate every observation field; board is allowed public metadata and is
    // retained in the EXACT full-observation cache key, never used for ranking.
    try { assertObservationBoundary(input); normalizePublicProofObservation(input); }
    catch (error) { stats.structuralErrors++; throw error; }
    const obs = structuredClone(input), key = canonical([obs, system]);
    const policyKey = traceFingerprint([obs, system]);
    const record: ObserverDecisionAudit = { key: policyKey, support: 0, requestedSupport: 0,
      status: 'unknown', cardId: null, formalCardId: null, preferredCardId: null,
      legalCardIds: obs.legalCards.map(c => c.id).sort(), evaluations: [],
      sampleFingerprints: [], sampleSource: 'not-sampled', reason: 'not-completed' };
    const save = (): void => {
      const index = ledger.get(key);
      if (index === undefined) { ledger.set(key, stats.decisions.length); stats.decisions.push(structuredClone(record)); }
      else stats.decisions[index] = structuredClone(record);
    };
    const unknown = (reason: string): ObserverDecision => {
      stats.incomplete++; record.reason = reason; save();
      return { cardId: null, reason, support: record.support, cacheHit: false, policyKey,
        source: 'observer-owned-dds8', status: 'unknown' };
    };
    if (now() >= options.deadlineMs) return unknown('observer-deadline-before-decision');
    const cached = cache.get(key);
    if (cached) {
      stats.cacheHits++; completeSupport(cached.support);
      if (cached.reason === 'observer-forced-legal-card') stats.forcedChoices++;
      return { ...cached, cacheHit: true };
    }
    // A mandatory legal action is exact and needs no hidden-hand hypothesis.
    // Support zero is complete only for this zero-choice path, never for DDS.
    if (obs.legalCards.length === 1) {
      const cardId = obs.legalCards[0].id;
      const decision: ObserverDecision = { cardId, reason: 'observer-forced-legal-card',
        support: 0, cacheHit: false, policyKey, source: 'observer-owned-dds8', status: 'complete' };
      record.status = 'complete'; record.cardId = cardId; record.formalCardId = cardId;
      record.preferredCardId = cardId; record.sampleSource = 'not-needed-forced'; record.reason = decision.reason;
      stats.forcedChoices++; completeSupport(0); save(); cache.set(key, { ...decision }); return decision;
    }
    let batch: ReturnType<typeof sampleDealsPrefix>;
    try { batch = sampleDealsPrefix(obs, system, 24, 8); record.sampleSource = 'legacy24-constrained-prefix8'; }
    catch (error) {
      if (!(error instanceof Error) || error.message !== CONSTRAINED_EMPTY) {
        stats.structuralErrors++; record.status = 'structural-error'; record.reason = 'observer-sampling-structural-error'; save(); throw error;
      }
      if (now() >= options.deadlineMs) return unknown('observer-deadline-before-physical-empty-rescue');
      stats.physicalFallbacks++;
      try { batch = samplePhysicalDealsPrefix(obs, 24, 8, { deadlineMs: options.deadlineMs, now }); }
      catch (error) {
        stats.structuralErrors++; record.status = 'structural-error'; record.reason = 'observer-physical-sampling-structural-error'; save(); throw error;
      }
      record.sampleSource = 'legacy24-physical-empty-prefix8';
    }
    const unique = new Set<string>();
    const samples = batch.samples.filter(sample => {
      const layout = SEATS.map(seat => sample.hands[seat].map(c => c.id).sort().join(',')).join('|');
      if (unique.has(layout)) return false;
      unique.add(layout); return true;
    }).slice(0, 8);
    record.requestedSupport = samples.length;
    record.sampleFingerprints = samples.map(sample => traceFingerprint(SEATS.map(seat => sample.hands[seat].map(c => c.id).sort())));
    if (!samples.length) { stats.empty++; return unknown('observer-no-valid-inner-hypothesis'); }
    if (now() >= options.deadlineMs) return unknown('observer-deadline-after-sampling');
    const evaluations: SampleEvaluation[] = [];
    for (const sample of samples) {
      if (now() >= options.deadlineMs) return unknown('observer-deadline-before-atomic-dds');
      const position = sampledPosition(obs, sample.hands, policyKey);
      let raw: ReturnType<RuntimeEngine['raw']>;
      try { stats.ddsSolves++; raw = engine.raw(position.deal); }
      catch (_error) { stats.runtimeErrors++; return unknown('observer-dds-runtime-error'); }
      try {
        const evaluation = normalizeResult(position, raw);
        assertAtomicEvaluation(obs, evaluation);
        evaluations.push(evaluation);
        record.evaluations.push({ candidates: evaluation.candidates.map(c => ({ cardId: c.cardId, declarerTricks: c.declarerTricks })) });
        record.support = evaluations.length;
      } catch (error) {
        stats.structuralErrors++; record.status = 'structural-error'; record.reason = 'observer-dds-atomic-structural-error'; save(); throw error;
      }
      // A complete atomic solve crossing the deadline is retained diagnostically,
      // but commits no card, even if the other requested support was complete.
      if (now() >= options.deadlineMs) return unknown('observer-deadline-after-atomic-dds');
    }
    const target = obs.contract.level + 6, declaring = sideOf(obs.actingSeat) === sideOf(obs.contract.declarer);
    const preferred = chooseDirectProxyCard(obs, system).id;
    record.preferredCardId = preferred;
    const rows = obs.legalCards.map(card => {
      const values = evaluations.map(e => e.candidates.find(c => c.cardId === card.id)!.declarerTricks);
      return { cardId: card.id, make: values.filter(v => v >= target).length,
        tricks: values.reduce((sum, value) => sum + value, 0) };
    });
    rows.sort((a, b) => (declaring ? b.make - a.make : a.make - b.make) ||
      (declaring ? b.tricks - a.tricks : a.tricks - b.tricks) ||
      Number(b.cardId === preferred) - Number(a.cardId === preferred) ||
      (a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0));
    const formalCardId = rows[0].cardId, cardId = sendAttitude(obs, formalCardId).cardId;
    if (!obs.legalCards.some(c => c.id === cardId)) {
      stats.structuralErrors++; record.status = 'structural-error'; record.reason = 'observer-ranked-card-illegal'; save();
      throw new Error('Observer policy selected an illegal card');
    }
    if (now() >= options.deadlineMs) return unknown('observer-deadline-before-choice-commit');
    const decision: ObserverDecision = { cardId, reason: `observer-owned-dds8-complete-support-${evaluations.length}`,
      support: evaluations.length, cacheHit: false, policyKey, source: 'observer-owned-dds8', status: 'complete' };
    record.status = 'complete'; record.cardId = cardId; record.formalCardId = formalCardId; record.reason = decision.reason;
    save(); completeSupport(decision.support); cache.set(key, { ...decision }); return decision;
  };
  return { policy, stats };
}
