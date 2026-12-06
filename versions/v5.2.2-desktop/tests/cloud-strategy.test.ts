import { describe, expect, it, vi } from 'vitest';
import { legalCalls } from '../src/core/auction';
import { deck } from '../src/core/deal';
import { applyCall, newGame, playCard } from '../src/core/game';
import { CloudError, getCloudUsage, normalizeCloudUsage } from '../src/ai/cloud-client';
import { cloudDecisionMessages, cloudSystemPrompt, decideCloudBid, parseCloudSelection, shortlistCloudBid, shortlistCloudPlay } from '../src/ai/cloud-strategy';
import { observe, type BiddingObservation, type PlayObservation } from '../src/ai/observation';
import type { PlayDecision } from '../src/ai/play-advisor-types';
import type { AuctionEntry } from '../src/core/types';

const opening: AuctionEntry[] = [{ seat: 'N', call: { kind: 'bid', level: 1, strain: 'D' } }];
const hand = deck().filter(card => ['H14','H12','H10','H8','H3','S13','S7','S4','C8','C6','C3','D9','D4'].includes(card.id));
const bidObs: BiddingObservation = { board: 1, seat: 'E', actingSeat: 'E', vulnerability: 'None', phase: 'auction',
  hand, auction: opening, legalCalls: legalCalls(opening, 'E') };

describe('cloud strategy', () => {
  it('keeps the public prefix stable across seats and same-seat updates while separating phases and agreement versions', () => {
    const original = cloudDecisionMessages(bidObs, 'sayc', []);
    const differentSeat = cloudDecisionMessages({ ...bidObs, seat: 'S', actingSeat: 'S', hand: [] }, 'sayc', []);
    const changedAuction = cloudDecisionMessages({ ...bidObs, auction: [...opening, { seat: 'E', call: { kind: 'pass' } }] }, 'sayc', []);
    expect(original[0]).toEqual(differentSeat[0]);
    expect(original[0]).toEqual(changedAuction[0]);
    expect(original[1]).not.toEqual(differentSeat[1]);
    expect(original[1].content.split('"seat"')[0]).toBe(differentSeat[1].content.split('"seat"')[0]);
    expect(original[1].content.split(']]')[0]).toBe(changedAuction[1].content.split('],[')[0]);
    expect(cloudSystemPrompt('play', 'sayc')).not.toBe(original[0].content);
    expect(cloudSystemPrompt('auction', 'sayc', 'previous-version')).not.toBe(original[0].content);
  });

  it('serializes only the observing hand and exposed dummy and strips game and solver internals', () => {
    let state = newGame(1, 'test-secret');
    state = applyCall(state, 'N', { kind: 'bid', level: 1, strain: 'NT' });
    for (const seat of ['E', 'S', 'W'] as const) state = applyCall(state, seat, { kind: 'pass' });
    const lead = observe(state) as PlayObservation;
    const contaminated = { ...lead, ...{ seed: state.seed, hands: state.hands, sampledHands: state.hands } };
    const before = cloudDecisionMessages(contaminated, 'sayc', []);
    const payload = JSON.parse(before[1].content);
    expect(payload.hand.toSorted()).toEqual(state.hands.E.map(card => card.id).sort());
    expect(payload.dummy).toBeNull();
    expect(before[1].content).not.toContain('test-secret');
    for (const seat of ['N', 'S', 'W'] as const) {
      expect(state.hands[seat].every(card => !before[1].content.includes(JSON.stringify(card.id)))).toBe(true);
    }
    state = playCard(state, 'E', lead.legalCards[0].id);
    const dummyTurn = observe(state) as PlayObservation;
    const after = cloudDecisionMessages(dummyTurn, 'sayc', []);
    expect(before[0]).toEqual(after[0]);
    const visible = JSON.parse(after[1].content);
    expect(visible).toMatchObject({ seat: 'N', actingSeat: 'S', dummy: { seat: 'S' } });
    expect(visible.dummy.cards.toSorted()).toEqual(state.hands.S.map(card => card.id).sort());
    for (const seat of ['E', 'W'] as const) {
      expect(state.hands[seat].every(card => !after[1].content.includes(JSON.stringify(card.id)))).toBe(true);
    }
  });

  it('keeps the qualified local call and offers a natural alternative while keeping hard responses local', () => {
    expect(shortlistCloudBid(bidObs, 'sayc', { kind: 'bid', level: 1, strain: 'H' }).map(item => item.id)).toEqual(['1H', 'pass']);
    const auction: AuctionEntry[] = [
      { seat: 'E', call: { kind: 'bid', level: 1, strain: 'NT' } },
      { seat: 'S', call: { kind: 'pass' } },
      { seat: 'W', call: { kind: 'bid', level: 2, strain: 'D' } },
      { seat: 'N', call: { kind: 'pass' } }
    ];
    expect(shortlistCloudBid({ ...bidObs, auction, legalCalls: legalCalls(auction, 'E') },
      'sayc', { kind: 'bid', level: 2, strain: 'H' })).toEqual([]);
  });

  it('requires matching support and excludes duplicate tactical groups and clearly inferior cards', () => {
    const cards = deck().filter(card => ['H14', 'H13', 'H6', 'S3', 'D5'].includes(card.id));
    const obs: PlayObservation = {
      ...bidObs, phase: 'play', contract: { level: 1, strain: 'NT', doubled: 0, declarer: 'N', dummy: 'S', leader: 'E' },
      actingHand: cards, hand: cards, dummy: null, legalCards: cards, currentTrick: [], completedTricks: [],
      handSizes: { N: 5, E: 5, S: 5, W: 5 }, tricksWon: { NS: 0, EW: 0 }
    };
    const makeDecision = (count: number): PlayDecision => ({
      cardId: 'H14', engine: 'sampled-dds', sampleCount: count, elapsedMs: 1, attemptedSamples: count, fallback: false,
      reasonTags: [], publicKey: 'local-internal', candidates: cards.map(card => ({ cardId: card.id,
        support: card.id === 'D5' ? count - 1 : count, makeRate: card.id === 'S3' ? 0.9 : 0.1,
        expectedDeclarerTricks: card.id === 'S3' ? 6.5 : 5, worstDeclarerTricks: 4, bestDeclarerTricks: 7 }))
    });
    expect(shortlistCloudPlay(obs, 'H14', makeDecision(3))).toEqual([]);
    expect(shortlistCloudPlay(obs, 'H14', makeDecision(4)).map(item => item.id)).toEqual(['H14', 'H6']);
    expect(shortlistCloudPlay(obs, 'H14', makeDecision(8)).map(item => item.id)).toEqual(['H14', 'H6']);
  });

  it('accepts only listed IDs or explicit abstention in the strict output shape', () => {
    const choices = [{ id: '1H', value: 'hearts', evidence: {} }];
    expect(parseCloudSelection('{"candidate":"1H","reason":"红心有五张"}', choices))
      .toEqual({ candidate: 'hearts', reason: '红心有五张' });
    expect(parseCloudSelection('{"candidate":null,"reason":"保留本地建议"}', choices)).toBeNull();
    for (const reply of ['incorrect', '[]', '{"candidate":"2H","reason":"未列出"}',
      '{"candidate":"1H","reason":"  "}', '{"candidate":"1H","reason":"好","extra":true}']) {
      expect(() => parseCloudSelection(reply, choices)).toThrow(CloudError);
    }
  });

  it('keeps omitted counters distinct from explicit zero', () => {
    expect(normalizeCloudUsage(undefined)).toBeUndefined();
    expect(normalizeCloudUsage({ inputTokens: 16 })).toEqual({ inputTokens: 16 });
    expect(normalizeCloudUsage({ inputTokens: 16, cachedTokens: 0 })).toEqual({ inputTokens: 16, cachedTokens: 0 });
    expect(normalizeCloudUsage({ cachedTokens: '0', inputTokens: -1 })).toBeUndefined();
  });

  it('counts qualified calls, sends the same-origin session header, and rejects a response after cancellation', async () => {
    const baseline = { kind: 'bid', level: 1, strain: 'H' } as const;
    const requestGate = vi.fn(() => false);
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: true, session: 'local-session',
        config: { baseUrl: 'https://gateway.test/v1', model: 'fixture', hasKey: true, remember: false } }))
      .mockResolvedValueOnce(Response.json({ ok: true, content: '{"candidate":"pass","reason":"控制竞争风险"}',
        usage: { inputTokens: 12, cachedTokens: 0 } }));
    vi.stubGlobal('fetch', transport);
    try {
      await expect(decideCloudBid(bidObs, 'sayc', baseline, { purpose: 'robot', onRequest: requestGate })).resolves.toBeNull();
      expect(requestGate).toHaveBeenCalledTimes(1);
      expect(transport).not.toHaveBeenCalled();
      await expect(decideCloudBid(bidObs, 'sayc', baseline, { purpose: 'hint' })).resolves.toMatchObject({
        candidate: { kind: 'pass' }, usage: { inputTokens: 12, cachedTokens: 0 }
      });
      expect(transport.mock.calls.map(([path]) => path)).toEqual(['/api/model/status', '/api/model/decide']);
      expect(new Headers(transport.mock.calls[1][1]?.headers).get('X-BridgeLab-Model-Session')).toBe('local-session');
      expect(getCloudUsage()).toMatchObject({ requests: 1, cacheReports: 1, inputTokens: 12, cachedTokens: 0 });

      const controller = new AbortController();
      transport.mockImplementationOnce(async () => {
        controller.abort();
        return Response.json({ ok: true, content: '{"candidate":"pass","reason":"迟到应答"}' });
      });
      await expect(decideCloudBid(bidObs, 'sayc', baseline, { purpose: 'robot', signal: controller.signal }))
        .rejects.toMatchObject({ code: 'cancelled' });
      expect(getCloudUsage().requests).toBe(1);

      const openingObs = { ...bidObs, auction: [], legalCalls: legalCalls([], 'E') };
      await expect(decideCloudBid(openingObs, 'sayc', baseline, { purpose: 'robot' })).resolves.toBeNull();
      expect(transport).toHaveBeenCalledTimes(3);
      transport.mockResolvedValueOnce(Response.json({ ok: true, content: '{"candidate":"1H","reason":"红心是五张套"}' }));
      await expect(decideCloudBid(openingObs, 'sayc', baseline, { purpose: 'hint' })).resolves.toMatchObject({ candidate: baseline });
      const prompt = JSON.parse(String(transport.mock.calls[3][1]?.body));
      expect(JSON.parse(prompt.messages[1].content).candidates.map(({ id }: { id: string }) => id)).toEqual(['1H']);
      transport.mockResolvedValueOnce(Response.json({ ok: true, content: '{"candidate":"pass","reason":"擅自改变选择"}' }));
      await expect(decideCloudBid(openingObs, 'sayc', baseline, { purpose: 'hint' })).rejects.toMatchObject({ code: 'invalid_response' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
