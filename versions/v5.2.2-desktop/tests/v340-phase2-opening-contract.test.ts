import { afterAll, afterEach, expect, test, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sampleDeals, CONSTRAINED_EMPTY } from '../src/ai/play-sampler';
import { sampleDeals as baselineSamples } from '../../v3.3.3-desktop/src/ai/play-sampler';
import { resolveOpeningContract } from '../src/ai/play-opening-contract';
import * as semantics from '../src/ai/bidding-semantics';
import { advisePlay, type SampleEvaluation } from '../src/ai/play-advisor-core';
import { observe, type PlayObservation } from '../src/ai/observation';
import { buildPublicPlayModel, publicPlayKey } from '../src/ai/play-public-model';
import { newGameFromDeal, applyCall, playCard, controllerFor, assertGameIntegrity } from '../src/core/game';
import { legalCards } from '../src/core/play';
import { SEATS, type Card, type GameState, type Seat, type Suit, type AuctionEntry } from '../src/core/types';
import type { BiddingSystem } from '../src/ai/systems';
import type { AnalysisPosition } from '../src/analysis/types';
import type { PlayDecision } from '../src/ai/play-advisor-types';

const archivePath = resolve('../../experiments/play-early-plan-v1-20261109/runs/development12/boards.json');
const archiveBytes = readFileSync(archivePath);
const boards = JSON.parse(archiveBytes.toString('utf8')).boards;
const evidence: Record<string, unknown>[] = [];
const points = (cards: Card[]) => cards.reduce((sum, card) => sum + Math.max(0, card.rank - 10), 0);
const board = (id: string) => boards.find((entry: { id: string }) => entry.id === id);
const range = (min: number, max: number) => ({ min, max });

function restore(item: typeof boards[number]): GameState {
  let state = newGameFromDeal(item.board, item.seed, structuredClone(item.hands), item.dealer, item.vulnerability);
  for (const entry of item.auction) state = applyCall(state, entry.seat, entry.call);
  assertGameIntegrity(state);
  return state;
}

/** Counterfactual auction on an unchanged, already archived mother deal. This
 * isolates the HCP filter and does not assert the hand qualifies in suit/shape. */
function publicOpener(id: string, opener: Seat, suit: Suit = 'H', targetHcpPlayed = 0): PlayObservation {
  const item = board(id);
  let state = newGameFromDeal(item.board, item.seed, structuredClone(item.hands), opener, item.vulnerability);
  state = applyCall(state, opener, { kind: 'bid', level: 2, strain: suit });
  for (let n = 0; n < 3; n++) state = applyCall(state, state.turn, { kind: 'pass' });
  // Reveal dummy and retain the opener's own initial hand as legally known.
  state = playCard(state, state.turn, legalCards(state.hands[state.turn], state.currentTrick)[0].id);
  for (let n = 0; n < 48; n++) {
    const obs = observe(state) as PlayObservation;
    const played = buildPublicPlayModel(obs).playedBySeat[opener];
    if (controllerFor(state) === opener && points(played) >= targetHcpPlayed && obs.legalCards.length > 1) return obs;
    const legal = legalCards(state.hands[state.turn], state.currentTrick);
    const preferred = [...legal].sort((a, b) => state.turn === opener ? b.rank - a.rank : a.rank - b.rank)[0];
    state = playCard(state, state.turn, preferred.id);
    if (state.phase !== 'play') break;
  }
  throw new Error('Archived hand did not reach requested public HCP counterexample');
}

const evaluate = (position: AnalysisPosition): SampleEvaluation => ({ candidates: position.legalCards.map(card => ({
  cardId: card.id, declarerTricks: Math.max(position.wonByDeclarer, Math.min(7, position.wonByDeclarer + position.remainingTricks))
})) } as SampleEvaluation);
const engine = { raw: () => { throw new Error('Injected complete evaluation should be used'); } };

afterEach(() => vi.restoreAllMocks());
afterAll(() => writeFileSync('artifacts/v340-sequential-20261110/phase2/quality-evidence.json', JSON.stringify({
  boundary: 'Finite sampler contract checks on unchanged archived development mothers; counterfactual auctions are not new policy-strength evidence',
  archivePath, archiveSha256: createHash('sha256').update(archiveBytes).digest('hex'), newMotherDeals: 0, trainingCalls: 0, rows: evidence
}, null, 2) + '\n'));

test.each(['sayc', 'two-over-one'] as const)('%s actually samples public five/eleven-HCP openers rejected by v333', system => {
  for (const [id, opener, expected] of [
    ['development-minor-04', 'E', 5], ['development-NT-04', 'N', 11]
  ] as const) for (const suit of ['D', 'H', 'S'] as const) {
    const obs = publicOpener(id, opener, suit);
    expect(points([...obs.hand, ...buildPublicPlayModel(obs).playedBySeat[opener]])).toBe(expected);
    expect(() => baselineSamples(obs, system, 2)).toThrow(CONSTRAINED_EMPTY);
    const result = sampleDeals(obs, system, 2);
    expect(result.samples).toHaveLength(2);
    expect(result.openingContract).toMatchObject({ source: 'public-meaning', range: range(5, 11), publicRange: range(5, 11) });
    for (const sample of result.samples) expect(points([...sample.hands[opener], ...buildPublicPlayModel(obs).playedBySeat[opener]])).toBe(expected);
    evidence.push({ kind: 'changed-boundary', id, opener, suit, system, hcp: expected, baseline: 'constrained-empty', samples: result.samples.length, attempts: result.attempts });
  }
});

test('unchanged archived ordinary openings retain every v333 sample key and attempt count', () => {
  let checked = 0;
  for (const item of boards) {
    const first = item.auction.find((entry: AuctionEntry) => entry.call.kind === 'bid');
    if (first.call.level === 2 && ['D', 'H', 'S'].includes(first.call.strain)) continue;
    const obs = observe(restore(item)) as PlayObservation;
    for (const system of ['sayc', 'two-over-one', 'natural-lite', 'precision'] as const) {
      let baseline: ReturnType<typeof baselineSamples>;
      try { baseline = baselineSamples(obs, system, 4); }
      catch (error) {
        expect(() => sampleDeals(obs, system, 4)).toThrow((error as Error).message);
        evidence.push({ kind: 'unchanged-empty', id: item.id, system });
        continue;
      }
      const current = sampleDeals(obs, system, 4);
      expect(current.samples.map(sample => sample.key)).toEqual(baseline.samples.map(sample => sample.key));
      expect(current.attempts).toBe(baseline.attempts);
      checked++;
      evidence.push({ kind: 'exact-stream', id: item.id, system, attempts: current.attempts, sampleKeys: current.samples.map(sample => sample.key) });
    }
  }
  expect(checked).toBeGreaterThan(30);
});

test('all unchanged recognized opening windows remain exact, including archived natural-lite', () => {
  const base = publicOpener('development-major-01', 'E');
  for (const system of ['sayc', 'two-over-one', 'precision', 'natural-lite'] as const) {
    for (const level of [1, 2]) for (const strain of ['C', 'D', 'H', 'S', 'NT'] as const) {
      const obs = { ...base, auction: [{ seat: 'E', call: { kind: 'bid', level, strain } }] } as PlayObservation;
      const contract = resolveOpeningContract(obs, system);
      const numericChange = ['sayc', 'two-over-one'].includes(system) && level === 2 && ['D', 'H', 'S'].includes(strain);
      if (numericChange) { expect(contract.range).toEqual({ seat: 'E', min: 5, max: 11 }); continue; }
      expect(contract.diagnostics.source).not.toBe('physical-fallback');
      let old: ReturnType<typeof baselineSamples>;
      try { old = baselineSamples(obs, system, 1); }
      catch (error) { expect(() => sampleDeals(obs, system, 1)).toThrow((error as Error).message); continue; }
      const current = sampleDeals(obs, system, 1);
      expect(current.samples).toEqual(old.samples); expect(current.attempts).toBe(old.attempts);
    }
  }
});

test('natural one-suit eleven-HCP archived opening stays deferred and future rebids never narrow its filter', () => {
  const obs = publicOpener('development-NT-04', 'N');
  obs.auction = [{ seat: 'N', call: { kind: 'bid', level: 1, strain: 'S' } },
    { seat: 'E', call: { kind: 'pass' } }, { seat: 'S', call: { kind: 'bid', level: 2, strain: 'C' } },
    { seat: 'W', call: { kind: 'pass' } }, { seat: 'N', call: { kind: 'bid', level: 3, strain: 'H' } }];
  const spy = vi.spyOn(semantics, 'publicCallMeaningAt');
  const contract = resolveOpeningContract(obs, 'two-over-one');
  expect(contract.diagnostics).toMatchObject({ source: 'legacy-deferred', reason: 'one-suit-style-deferred', range: range(11, 22), publicRange: range(12, 21) });
  expect(spy.mock.calls[0][0]).toEqual(obs.auction.slice(0, 1));
  expect(sampleDeals(obs, 'two-over-one', 2).samples).toHaveLength(2);
});

test('Precision six/ten boundaries keep initial played HCP while excluding five/eleven', () => {
  for (const [id, opener, expected] of [['development-major-01', 'N', 6], ['development-major-01', 'E', 10]] as const) {
    const obs = publicOpener(id, opener, 'H', 1);
    const played = buildPublicPlayModel(obs).playedBySeat[opener];
    expect(points(obs.hand)).toBeLessThan(expected);
    expect(points([...obs.hand, ...played])).toBe(expected);
    const old = baselineSamples(obs, 'precision', 2), current = sampleDeals(obs, 'precision', 2);
    expect(current.samples).toEqual(old.samples); expect(current.attempts).toBe(old.attempts);
    expect(current.openingContract?.range).toEqual(range(6, 10));
    evidence.push({ kind: 'initial-played-hcp', id, opener, expected, remainingHcp: points(obs.hand), playedHcp: points(played) });
  }
  for (const [id, opener] of [['development-minor-04', 'E'], ['development-NT-04', 'N']] as const) {
    expect(() => sampleDeals(publicOpener(id, opener), 'precision', 2)).toThrow(CONSTRAINED_EMPTY);
  }
  // Twelve initial points must remain excluded even after an honor is played.
  const twelve = publicOpener('development-major-03', 'S', 'H', 1);
  expect(points(twelve.hand)).toBeLessThan(12);
  expect(() => sampleDeals(twelve, 'two-over-one', 2)).toThrow(CONSTRAINED_EMPTY);
});

test('production advisor returns legal cards and coherent opening diagnostics in every progress/final result', async () => {
  const obs = publicOpener('development-minor-04', 'E', 'D');
  const progress: PlayDecision[] = [];
  const decision = await advisePlay({ observation: obs, system: 'two-over-one', strength: 'standard' }, engine,
    { now: () => 0, evaluate, onProgress: item => progress.push(item) });
  expect(decision.engine).toBe('sampled-dds'); expect(decision.sampleCount).toBe(8);
  expect(decision.emptyRecovery?.triggered).toBe(false);
  expect(progress).toHaveLength(8);
  for (const item of [...progress, decision]) {
    expect(obs.legalCards.some(card => card.id === item.cardId)).toBe(true);
    expect(item.openingContract).toEqual(decision.openingContract);
    expect(item.reasonTags.some(tag => /first-opening|legacy-deferred|public-meaning/.test(tag))).toBe(false);
  }
  expect(decision.openingContract).toMatchObject({ source: 'public-meaning', range: range(5, 11) });
  progress[0].openingContract!.range!.min = 99;
  expect(decision.openingContract!.range!.min).toBe(5);
  evidence.push({ kind: 'production-path', legalCard: decision.cardId, samples: decision.sampleCount, progress: progress.length, openingContract: decision.openingContract });
});

test.each(['unknown', 'invalid'] as const)('%s structured meaning uses bounded physical fallback, retains diagnostics and respects deadline', async kind => {
  const obs = publicOpener('development-minor-04', 'E', 'D');
  const actual = semantics.publicCallMeaningAt(obs.auction, 0, 'sayc');
  vi.spyOn(semantics, 'publicCallMeaningAt').mockReturnValue({ ...actual,
    ...(kind === 'unknown' ? { defined: false } : { hcpRange: { min: 12, max: 5 } }) });
  const progress: PlayDecision[] = [];
  const decision = await advisePlay({ observation: obs, system: 'sayc', strength: 'standard', timeoutMs: 100 }, engine,
    { now: () => 0, evaluate, onProgress: item => progress.push(item) });
  expect(decision.engine).toBe('sampled-dds'); expect(decision.sampleCount).toBe(8);
  expect(decision.emptyRecovery).toMatchObject({ triggered: true, source: 'physical-unweighted', recoveredSamples: 8 });
  expect(decision.openingContract).toMatchObject({ source: 'physical-fallback', reason: kind === 'unknown' ? 'public-meaning-unavailable' : 'invalid-public-range' });
  expect(progress.every(item => item.openingContract?.source === 'physical-fallback')).toBe(true);
  let ticks = 0, evaluations = 0;
  const stopped = await advisePlay({ observation: obs, system: 'sayc', strength: 'standard', timeoutMs: 4 }, engine,
    { now: () => ticks++, evaluate: position => { evaluations++; return evaluate(position); } });
  expect(stopped.engine).toBe('safety'); expect(stopped.sampleCount).toBe(0); expect(evaluations).toBe(0);
  expect(obs.legalCards.some(card => card.id === stopped.cardId)).toBe(true);
  evidence.push({ kind: 'fallback', meaning: kind, completed: decision.sampleCount, deadlineStopped: stopped.engine, evaluationsAfterDeadline: evaluations });
});

test('private truth/seed fields and None vulnerability cannot alter samples or production decisions', async () => {
  const obs = publicOpener('development-minor-04', 'E', 'D'); obs.vulnerability = 'None';
  const polluted = { ...structuredClone(obs), seed: 'excluded-private-seed', hands: board('development-NT-04').hands,
    initialHands: board('development-major-01').hands, actual: { truth: 'unavailable-to-policy' } };
  expect(publicPlayKey(polluted)).toBe(publicPlayKey(obs));
  expect(sampleDeals(polluted, 'two-over-one', 4)).toEqual(sampleDeals(obs, 'two-over-one', 4));
  const run = (observation: PlayObservation) => advisePlay({ observation, system: 'two-over-one', strength: 'standard' }, engine, { now: () => 0, evaluate });
  expect(await run(polluted)).toEqual(await run(obs));
  expect(SEATS.flatMap(seat => buildPublicPlayModel(obs).knownHands[seat] ?? []).length).toBe(26);
});

test('unknown meaning never rescues contradictory public card identities', async () => {
  const obs = publicOpener('development-minor-04', 'E', 'D');
  const actual = semantics.publicCallMeaningAt(obs.auction, 0, 'sayc');
  vi.spyOn(semantics, 'publicCallMeaningAt').mockReturnValue({ ...actual, defined: false });
  obs.currentTrick[0].card.rank = 99;
  let evaluations = 0;
  const decision = await advisePlay({ observation: obs, system: 'sayc', strength: 'standard' }, engine,
    { now: () => 0, evaluate: position => { evaluations++; return evaluate(position); } });
  expect(decision.engine).toBe('safety'); expect(decision.sampleCount).toBe(0); expect(evaluations).toBe(0);
  expect(decision.reasonTags.join(' ')).toContain('公开牌张身份不一致');
  expect(obs.legalCards.some(card => card.id === decision.cardId)).toBe(true);
});
