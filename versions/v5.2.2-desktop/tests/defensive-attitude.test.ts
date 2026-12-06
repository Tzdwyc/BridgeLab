import { expect, test, vi } from 'vitest';
import { ATTITUDE_AGREEMENT, REFERENCE_CARDING, cardingContextKey, historicalSenderObservation,
  physicallyEquivalentSpots, readAttitude, sendAttitude } from '../src/ai/defensive-attitude';
import { advisePlay, aggregateAttitudeCandidates, aggregateOldCandidates, type SampleEvaluation } from '../src/ai/play-advisor-core';
import { observe, type PlayObservation } from '../src/ai/observation';
import { publicPlayKey } from '../src/ai/play-public-model';
import { sampleDeals } from '../src/ai/play-sampler';
import { chooseBaseCard, chooseCard } from '../src/ai/playing';
import { PlayAdvisorClient } from '../src/ai/play-advisor-client';
import { type Card, type Hands, type Seat } from '../src/core/types';
import { functionalGame } from './fixtures/v331-lan-functional';
import { createCardingContextTracker } from '../src/controller/carding-context';

// Constructed finite invariant states only. These are not performance boards or new mother deals.
const c = (suit: Card['suit'], rank: number): Card => ({ id: `${suit}${rank}`, suit, rank });
function sender(encourage = true): PlayObservation {
  const hand = [c('H', 2), c('H', 3), encourage ? c('H', 12) : c('C', 12)];
  return { phase: 'play', board: 1, seat: 'W', actingSeat: 'W', vulnerability: 'None', auction: [], hand, actingHand: hand,
    legalCards: hand.filter(card => card.suit === 'H'), contract: { level: 1, strain: 'NT', doubled: 0, declarer: 'N', dummy: 'S', leader: 'E' },
    dummy: { seat: 'S', cards: [c('H', 11), c('C', 4)] },
    currentTrick: [{ seat: 'E', card: c('H', 14) }, { seat: 'N', card: c('H', 10) }], completedTricks: [],
    handSizes: { N: 3, E: 3, S: 2, W: 3 }, tricksWon: { NS: 0, EW: 0 }, carding: REFERENCE_CARDING };
}
function received() {
  const before = sender();
  const hand = [c('C', 2), c('C', 3)];
  const obs: PlayObservation = { ...before, seat: 'E', actingSeat: 'E', hand, actingHand: hand, legalCards: hand,
    currentTrick: [], completedTricks: [{ leader: 'E', winner: 'E', plays: [...before.currentTrick,
      { seat: 'W', card: c('H', 3) }, { seat: 'S', card: c('H', 11) }] }], dummy: { seat: 'S', cards: [c('C', 4)] },
    handSizes: { N: 2, E: 2, S: 1, W: 2 }, tricksWon: { NS: 0, EW: 1 } };
  const positive: Hands = { N: [c('S', 2), c('S', 3)], E: hand, S: [c('C', 4)], W: [c('H', 2), c('H', 12)] };
  const negative: Hands = { ...positive, N: [c('H', 12), c('S', 3)], W: [c('H', 2), c('C', 12)] };
  return { obs, positive, negative };
}

test('one attitude bit is sent using only equivalent spots, high with retained Q+ and low otherwise', () => {
  expect(sendAttitude(sender(), 'H2')).toEqual({ opportunity: true, emitted: true, changed: true, cardId: 'H3' });
  expect(sendAttitude(sender(false), 'H3')).toEqual({ opportunity: true, emitted: true, changed: true, cardId: 'H2' });
  expect(chooseCard(sender())).toBe('H3');
  expect(chooseBaseCard(sender())).toBe('H2');
});

test('unknown intermediate rank, honor, trump, singleton, and changed trick winner cannot carry a signal', () => {
  const obs = sender();
  expect(physicallyEquivalentSpots(obs, c('H', 2), c('H', 5))).toBe(false);
  expect(physicallyEquivalentSpots(obs, c('H', 10), c('H', 11))).toBe(false);
  expect(sendAttitude({ ...obs, contract: { ...obs.contract, strain: 'H' } }, 'H2').emitted).toBe(false);
  expect(sendAttitude({ ...obs, actingHand: [c('H', 2)], legalCards: [c('H', 2)] }, 'H2').emitted).toBe(false);
  const tactical = { ...obs, hand: [c('H', 5), c('H', 7), c('H', 12)], actingHand: [c('H', 5), c('H', 7), c('H', 12)],
    legalCards: [c('H', 5), c('H', 7)], currentTrick: [{ seat: 'E' as Seat, card: c('H', 4) }, { seat: 'N' as Seat, card: c('H', 6) }] };
  expect(physicallyEquivalentSpots(tactical, c('H', 5), c('H', 7))).toBe(true);
  expect(sendAttitude(tactical, 'H5').emitted).toBe(false);
});

test('same side but different exact trick winner is rejected, even against a known fourth hand', () => {
  const obs = sender();
  obs.currentTrick = [{ seat: 'E', card: c('H', 2) }, { seat: 'N', card: c('C', 6) }];
  obs.actingHand = obs.hand = [c('H', 3), c('H', 4), c('H', 12), c('H', 13), c('H', 14)]; obs.legalCards = obs.actingHand.slice(0, 2);
  obs.dummy = { seat: 'S', cards: [c('H', 5)] };
  // Both candidates have the same final winner (S), and same third-hand winner (W): equivalence is safe.
  expect(sendAttitude(obs, 'H3').emitted).toBe(true);
  obs.currentTrick[0].card = c('H', 3); obs.actingHand = obs.hand = [c('H', 2), c('H', 4), c('H', 12), c('H', 13), c('H', 14)]; obs.legalCards = obs.actingHand.slice(0, 2);
  expect(sendAttitude(obs, 'H2').emitted).toBe(false);
});

test('no context, human sender, declaring side, and second public opportunity are neutral', () => {
  const obs = sender();
  const { carding: _, ...legacy } = obs;
  expect(chooseCard(legacy)).toBe(chooseBaseCard(legacy));
  expect(sendAttitude({ ...obs, carding: { agreement: ATTITUDE_AGREEMENT, robotSeats: ['E'] } }, 'H2').emitted).toBe(false);
  expect(sendAttitude({ ...obs, contract: { ...obs.contract, declarer: 'E', dummy: 'W' } }, 'H2').emitted).toBe(false);
  const prior = { leader: 'E' as Seat, winner: 'E' as Seat, plays: [...obs.currentTrick, { seat: 'W' as Seat, card: c('H', 4) }, { seat: 'S' as Seat, card: c('H', 5) }] };
  expect(sendAttitude({ ...obs, completedTricks: [prior] }, 'H2').opportunity).toBe(false);
});

test('receiver reconstructs sender preplay hand and hides receiver private hand; evidence stays soft', () => {
  const { obs, positive, negative } = received();
  const historical = historicalSenderObservation(obs, positive, 0)!;
  expect(historical.hand.map(card => card.id).sort()).toEqual(['H12', 'H2', 'H3']);
  expect(historical.hand).not.toContainEqual(obs.hand[0]);
  expect(historical.dummy?.cards.map(card => card.id).sort()).toEqual(['C4', 'H11']);
  expect(historical.currentTrick).toHaveLength(2);
  expect(readAttitude(obs, positive)).toEqual({ opportunity: true, informative: true, weight: 1.1 });
  expect(readAttitude(obs, negative)).toEqual({ opportunity: true, informative: true, weight: 0.9 });
  expect(readAttitude({ ...obs, carding: { agreement: ATTITUDE_AGREEMENT, robotSeats: ['E'] } }, positive).weight).toBe(1);
  expect(readAttitude(obs, { ...positive, W: [c('H', 12)] })).toEqual({ opportunity: true, informative: false, weight: 1 });
});

test('weighted receiver changes only exact ties on BOTH old primary metrics and keeps integer equal-world support', () => {
  const { obs, positive, negative } = received();
  const evaluations = [[8, 6], [6, 8]].map(values => ({ candidates: obs.legalCards.map((card, index) => ({ cardId: card.id,
    declarerTricks: values[index], loss: values[index] - Math.min(...values), optimal: values[index] === Math.min(...values) })) })) as SampleEvaluation[];
  const reads = [readAttitude(obs, positive), readAttitude(obs, negative)];
  const old = aggregateOldCandidates(obs, 'two-over-one', evaluations), weighted = aggregateAttitudeCandidates(obs, 'two-over-one', evaluations, reads);
  expect(old[0].cardId).toBe('C2'); expect(weighted[0].cardId).toBe('C3');
  expect(weighted[0].makeRate).toBe(old[0].makeRate); expect(weighted[0].expectedDeclarerTricks).toBe(old[0].expectedDeclarerTricks);
  expect(weighted.every(candidate => candidate.support === 2)).toBe(true);
  evaluations[0].candidates[0].declarerTricks = 5;
  expect(aggregateAttitudeCandidates(obs, 'two-over-one', evaluations, reads)[0].cardId).toBe('C2');
});

test('production advisor applies sender once after formal choice, including progress and safety fallback', async () => {
  const obs = sender(); const progress: unknown[] = [];
  const fakeHands = { N: [], E: [], S: [], W: obs.actingHand } as Hands;
  const result = await advisePlay({ observation: obs, system: 'two-over-one', strength: 'standard' }, { raw: () => { throw new Error('unused'); } }, {
    now: () => 0, sampleDeals: () => ({ samples: [{ hands: fakeHands, key: 'finite' }], attempts: 1 }),
    evaluate: () => ({ candidates: obs.legalCards.map(card => ({ cardId: card.id, declarerTricks: 7, loss: 0, optimal: true })) }), onProgress: value => progress.push(value)
  });
  expect(result).toMatchObject({ cardId: 'H3', carding: { sender: { emitted: true, changed: true }, receiver: { choiceChanged: false } } });
  expect(progress[0]).toMatchObject({ cardId: 'H3', carding: result.carding });
  const fallback = await advisePlay({ observation: obs, system: 'two-over-one', strength: 'basic' });
  expect(fallback).toMatchObject({ cardId: 'H3', carding: { sender: { emitted: true, changed: true } } });
});

test('production advisor really reads a historical signal through sample weighting on an old-primary tie', async () => {
  const { obs, positive, negative } = received();
  const result = await advisePlay({ observation: obs, system: 'two-over-one', strength: 'standard' }, { raw: () => { throw new Error('unused'); } }, {
    now: () => 0, sampleDeals: () => ({ samples: [{ hands: positive, key: 'positive' }, { hands: negative, key: 'negative' }], attempts: 2 }),
    evaluate: position => ({ candidates: obs.legalCards.map((card, index) => ({ cardId: card.id,
      declarerTricks: position.key.includes('positive') ? [8, 6][index] : [6, 8][index],
      loss: position.key.includes('positive') ? [2, 0][index] : [0, 2][index],
      optimal: position.key.includes('positive') ? index === 1 : index === 0 })) })
  });
  expect(result).toMatchObject({ cardId: 'C3', sampleCount: 2, carding: { receiver: { informativeSamples: 2, neutralSamples: 0, choiceChanged: true } } });
});

test('public convention metadata changes only separate context identity, never base public key or sample sequence', () => {
  const state = functionalGame();
  const legacy = observe(state) as PlayObservation, contextual = observe(state, REFERENCE_CARDING) as PlayObservation;
  expect(publicPlayKey(contextual)).toBe(publicPlayKey(legacy));
  expect(sampleDeals(contextual, 'two-over-one', 8)).toEqual(sampleDeals(legacy, 'two-over-one', 8));
  expect(cardingContextKey(contextual)).not.toBe(cardingContextKey(legacy));
  expect(observe({ ...state, seed: 'unseen-other-seed' }, REFERENCE_CARDING)).toEqual(contextual);
  for (const key of ['seed', 'hands', 'initialHands']) expect(contextual).not.toHaveProperty(key);
});

test('worker hard timeout preserves the signal metadata and legal complete batch', async () => {
  vi.useFakeTimers();
  try {
    const obs = sender();
    const result = await advisePlay({ observation: obs, system: 'two-over-one', strength: 'standard' }, { raw: () => { throw new Error('unused'); } }, {
      now: () => 0, sampleDeals: () => ({ samples: [{ hands: { N: [], E: [], S: [], W: obs.actingHand }, key: 'finite' }], attempts: 1 }),
      evaluate: () => ({ candidates: obs.legalCards.map(card => ({ cardId: card.id, declarerTricks: 7, loss: 0, optimal: true })) })
    });
    const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null as Worker['onmessage'], onerror: null as Worker['onerror'] };
    const client = new PlayAdvisorClient(() => worker);
    const pending = client.advise({ observation: obs, system: 'two-over-one', strength: 'standard', timeoutMs: 100 });
    worker.onmessage!.call(worker as unknown as Worker, { data: { id: 1, progress: result } } as MessageEvent);
    await vi.advanceTimersByTimeAsync(250);
    expect(await pending).toMatchObject({ cardId: 'H3', carding: result.carding, diagnostics: { status: 'partial' } });
  } finally { vi.useRealTimers(); }
});

test('activation cutoff rejects old signal history and consumes its first opportunity without inventing a second one', () => {
  const { obs, positive } = received();
  expect(readAttitude({ ...obs, carding: { ...REFERENCE_CARDING, fromPlayPly: 3 } }, positive))
    .toEqual({ opportunity: false, informative: false, weight: 1 });
  expect(readAttitude({ ...obs, carding: { ...REFERENCE_CARDING, fromPlayPly: 2 } }, positive).informative).toBe(true);
  expect(sendAttitude({ ...sender(), carding: { ...REFERENCE_CARDING, fromPlayPly: 3 } }, 'H2').emitted).toBe(false);
  expect(sendAttitude({ ...sender(), carding: { ...REFERENCE_CARDING, fromPlayPly: 2 } }, 'H2').emitted).toBe(true);
  const later = { ...sender(), completedTricks: obs.completedTricks, carding: { ...REFERENCE_CARDING, fromPlayPly: 4 } };
  expect(sendAttitude(later, 'H2').opportunity).toBe(false);
  expect(cardingContextKey(obs)).not.toBe(cardingContextKey({ ...obs, carding: { ...REFERENCE_CARDING, fromPlayPly: 3 } }));
  expect(publicPlayKey(obs)).toBe(publicPlayKey({ ...obs, carding: { ...REFERENCE_CARDING, fromPlayPly: 3 } }));
});

test('local/hint activation retains public-prefix cutoff, reload/undo/new-board/reference branches stay conservative', () => {
  const tracker = createCardingContextTracker();
  const actions = Array.from({ length: 8 }, (_, rank) => ({ kind: 'play' as const, seat: 'N' as Seat, cardId: `S${rank + 2}` }));
  const position = (count: number, board = 1) => ({ board, actions: actions.slice(0, count) });
  expect(tracker.context(position(3)).fromPlayPly).toBe(3);
  expect(tracker.context(position(5)).fromPlayPly).toBe(3);
  expect(tracker.context(structuredClone(position(5)))).toEqual(tracker.context(position(5)));
  expect(tracker.context(position(2)).fromPlayPly).toBe(3); // stale hint cannot move activation backwards
  expect(tracker.context(position(6)).fromPlayPly).toBe(3);
  expect(tracker.context(position(4), 'reference').fromPlayPly).toBe(4);
  expect(tracker.context(position(7)).fromPlayPly).toBe(3); // reference did not reset local
  const reloaded = createCardingContextTracker();
  expect(reloaded.context(position(7)).fromPlayPly).toBe(7);
  tracker.reset('local'); // the store's explicit undo/restart epoch
  expect(tracker.context(position(2)).fromPlayPly).toBe(2);
  expect(tracker.context(position(0, 2)).fromPlayPly).toBe(0);
  expect(tracker.context(position(3, 2)).fromPlayPly).toBe(0);
  const branch = position(4, 2); branch.actions[0] = { kind: 'play', seat: 'N', cardId: 'C2' };
  expect(tracker.context(branch).fromPlayPly).toBe(4); // history-from-here branch is not retroactive
});
