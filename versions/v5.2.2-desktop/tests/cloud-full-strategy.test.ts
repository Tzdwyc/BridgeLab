import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cloudDecide, CloudError, type CloudMessage } from '../src/ai/cloud-client';
import { decideFullCloudTurn } from '../src/ai/cloud-full-strategy';
import { observe, type PlayObservation } from '../src/ai/observation';
import { legalCalls } from '../src/core/auction';
import { deck } from '../src/core/deal';
import { applyCall, newGameFromDeal, playCard } from '../src/core/game';
import { legalCards } from '../src/core/play';
import { PLAY_LESSONS } from '../src/tutorial/content/play';
import { startPractice } from '../src/tutorial/practice';
import { obs } from './precision-fixtures';

vi.mock('../src/ai/cloud-client', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/ai/cloud-client')>()), cloudDecide: vi.fn()
}));

const request = vi.mocked(cloudDecide);
const valid = (action: string, plan?: string) => ({ ok: true as const,
  content: JSON.stringify({ action, reason: '根据本手与公开牌况选择', ...(plan && { plan }) }) });
const timeoutMs = 20_000;
const pointsHand = { S: 'K842', H: 'AQ93', D: 'K43', C: 'Q4' };
const tail = (messages: readonly CloudMessage[]) => JSON.parse(messages[2].content);
const offerIds = (calls: ReturnType<typeof legalCalls>) => calls.map(call => call.kind === 'bid'
  ? `${call.level}${call.strain}` : call.kind);
const teachingTurn = () => {
  let state = startPractice(PLAY_LESSONS.find(lesson => lesson.id === 'p07')!.practice!);
  for (const [seat, id] of [['W', 'S13'], ['N', 'S4'], ['E', 'S2']] as const) state = playCard(state, seat, id);
  return state;
};

beforeEach(() => request.mockReset());

describe('full cloud decisions', () => {
  it('offers all 36 opening calls, plus natural and competitive actions in later turns, without a local baseline', async () => {
    const opening = obs('', pointsHand);
    request.mockResolvedValueOnce(valid('1NT')).mockResolvedValueOnce(valid('double'));
    await expect(decideFullCloudTurn(opening, 'sayc', { timeoutMs, agreementVersion: 'test-agreement' })).resolves.toMatchObject({
      action: { kind: 'bid', level: 1, strain: 'NT' }
    });
    const firstMessages = request.mock.calls[0][0];
    expect(firstMessages[0].content.startsWith('你正在参加一副复式合约桥牌（Duplicate Contract Bridge）。')).toBe(true);
    expect(JSON.parse(firstMessages[1].content)).toMatchObject({
      agreementVersion: 'test-agreement', decisionCard: { skill: { name: '开叫评估', agreement: expect.stringContaining('Blackwood') } }
    });
    expect(tail(firstMessages).legalCalls.map(({ id }: { id: string }) => id)).toEqual(offerIds(opening.legalCalls));
    expect(Object.keys(JSON.parse(firstMessages[1].content))[0]).toBe('decisionCard');
    expect(JSON.parse(firstMessages[1].content).decisionCard.identity).toContain('北家');
    expect(tail(firstMessages).legalCalls.every((call: object) => Object.keys(call).length === 1)).toBe(true);
    expect(tail(firstMessages).requiredReplies).toBeUndefined();
    expect(JSON.stringify(firstMessages)).not.toMatch(/baseline|recommendation|seed|samples/i);

    const competitive = obs('1S', pointsHand);
    await expect(decideFullCloudTurn(competitive, 'two-over-one', { timeoutMs, scoring: 'imp' })).resolves.toMatchObject({
      action: { kind: 'double' }
    });
    const secondMessages = request.mock.calls[1][0];
    expect(secondMessages[0]).toEqual(firstMessages[0]);
    expect(JSON.parse(secondMessages[1].content).decisionCard.skill.name).toBe('竞争叫牌');
    expect(JSON.parse(secondMessages[1].content)).toMatchObject({ scoring: 'imp', auction: [['N', '1S', 'natural-opening', false, 'none']] });
    expect(tail(secondMessages).legalCalls.map(({ id }: { id: string }) => id)).toEqual(offerIds(competitive.legalCalls));
  });

  it.each([
    { system: 'sayc', prefix: '1NT P 2C P', wrong: '2S', right: '2H' },
    { system: 'sayc', prefix: '1NT P 2D X', wrong: 'pass', right: '2H' },
    { system: 'sayc', prefix: '1NT P 4C 4H', wrong: 'double', right: 'pass' },
    { system: 'sayc', prefix: '2C P', wrong: '2NT', right: '2D' },
    { system: 'precision', prefix: '2D P 2NT P', wrong: '3C', right: '3D' },
    { system: 'sayc', prefix: '1H 2H P 2NT P', wrong: '3D', right: '3C' }
  ] as const)('requires factual $system response to $prefix while still offering every legal action', async ({ system, prefix, wrong, right }) => {
    const hand = system === 'precision' ? { S: 'K842', H: 'AQ93', D: '', C: 'KQ542' }
      : prefix === '1H 2H P 2NT P' ? { S: 'KJ842', H: '9', D: '43', C: 'AKQ42' } : pointsHand;
    const observed = obs(prefix, hand);
    const recorded: CloudMessage[][] = [];
    const onRequest = vi.fn();
    request.mockImplementationOnce(async messages => { recorded.push([...messages]); return valid(wrong); })
      .mockImplementationOnce(async messages => { recorded.push([...messages]); return valid(right); });
    await expect(decideFullCloudTurn(observed, system, { timeoutMs, onRequest })).resolves.toHaveProperty('reason');
    expect(onRequest).toHaveBeenCalledTimes(2);
    expect(tail(recorded[0]).legalCalls.map(({ id }: { id: string }) => id)).toEqual(offerIds(observed.legalCalls));
    expect(tail(recorded[0]).legalCalls).toContainEqual(expect.objectContaining({ id: wrong }));
    expect(tail(recorded[0]).requiredReplies).toEqual([right]);
    expect(JSON.parse(recorded[0][1].content).decisionCard.factsNow.requiredReplies).toEqual([right]);
    expect(recorded[0]).toHaveLength(3);
    expect(recorded[1].slice(0, 3)).toEqual(recorded[0]);
  });

  it('leaves a takeout-double penalty conversion to the model', async () => {
    request.mockResolvedValueOnce(valid('pass'));
    const observed = obs('1S X P', { S: 'AKJ94', H: '52', D: '632', C: 'K64' });
    await expect(decideFullCloudTurn(observed, 'sayc', { timeoutMs })).resolves.toMatchObject({ action: { kind: 'pass' } });
    expect(tail(request.mock.calls[0][0]).requiredReplies).toBeUndefined();
  });

  it('publishes only the convention confirmed by the robot for its selected call', async () => {
    const observed = obs('', pointsHand);
    const privateReason = '我手持红心A、Q，准备下一轮继续叫牌。';
    const options = { timeoutMs, purpose: 'robot' as const, history: null };
    request.mockImplementationOnce(async messages => {
      const offered = JSON.parse(messages.at(-1)!.content);
      expect(offered.publicMeaningByAction['1NT']).toBe('natural-nt');
      return { ok: true, content: JSON.stringify({ action: '1NT', reason: privateReason, publicMeaning: 'natural-nt' }) };
    });
    const result = await decideFullCloudTurn(observed, 'sayc', options);
    expect(result.publicCallMeaning).toMatch(/15[~–-]17/u);
    expect(result.publicCallMeaning).not.toContain(privateReason);
    expect(result.reason).toBe(privateReason);

    for (const publicMeaning of [privateReason, 'natural-opening', { role: 'natural-nt', hiddenHand: privateReason }]) {
      request.mockResolvedValueOnce({ ok: true, content: JSON.stringify({ action: '1NT', reason: privateReason, publicMeaning }) });
      await expect(decideFullCloudTurn(observed, 'sayc', options)).resolves.not.toHaveProperty('publicCallMeaning');
    }
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('uses only the controller hand and publicly revealed dummy, offers all legal leads and honors a lone follow', async () => {
    const cards = deck();
    const dummy = cards.filter(card => card.suit === 'H' ? card.rank === 2 : card.rank <= 5);
    const rest = cards.filter(card => !dummy.includes(card));
    const e = rest.filter(card => card.suit === 'H' || card.id === 'C6');
    const n = rest.filter(card => !e.includes(card)).slice(0, 13);
    let state = newGameFromDeal(1, 'private-full-cloud-deal', { N: n, E: e, S: dummy,
      W: rest.filter(card => !e.includes(card) && !n.includes(card)) }, 'N', 'None');
    state = applyCall(state, 'N', { kind: 'bid', level: 1, strain: 'NT' });
    for (const seat of ['E', 'S', 'W'] as const) state = applyCall(state, seat, { kind: 'pass' });
    const startLead = observe(state) as PlayObservation;
    const leadCard = startLead.legalCards.find(card => state.hands.S.filter(dummy => dummy.suit === card.suit).length === 1)!;
    expect(leadCard).toBeDefined();
    request.mockResolvedValueOnce(valid(leadCard.id));
    await decideFullCloudTurn({ ...startLead, actingHand: state.hands.W,
      dummy: { seat: 'S', cards: state.hands.S } }, 'sayc', { timeoutMs });
    const first = request.mock.calls[0][0];
    expect(first[0].content.startsWith('你正在参加一副复式合约桥牌（Duplicate Contract Bridge）。')).toBe(true);
    expect(Object.keys(JSON.parse(first[1].content))[0]).toBe('decisionCard');
    expect(JSON.parse(first[1].content).decisionCard.identity).toContain('东家防守方');
    expect(JSON.parse(first[1].content).decisionCard.skill.name).toBe('防守首攻');
    expect(tail(first)).toMatchObject({ controller: 'E', actingSeat: 'E', dummy: null });
    expect(tail(first).legalCards.map(({ id }: { id: string }) => id).sort()).toEqual(startLead.legalCards.map(card => card.id).sort());
    expect(tail(first).priorPlan).toBeUndefined();
    for (const seat of ['N', 'S', 'W'] as const) {
      expect(state.hands[seat].every(card => !JSON.stringify(tail(first)).includes(JSON.stringify(card.id)))).toBe(true);
    }

    state = playCard(state, 'E', leadCard.id);
    const dummyTurn = observe(state) as PlayObservation;
    const [onlyCard] = legalCards(state.hands.S, state.currentTrick);
    request.mockResolvedValueOnce(valid(onlyCard.id, '保留庄家手中进张'));
    await expect(decideFullCloudTurn(dummyTurn, 'sayc', { timeoutMs, plan: '按首攻重新估计分布' })).resolves.toMatchObject({
      action: onlyCard.id, plan: '保留庄家手中进张'
    });
    const second = request.mock.calls[1][0];
    expect(second[0]).toEqual(first[0]);
    expect(JSON.parse(second[1].content).decisionCard.skill.name).toBe('无将庄家');
    expect(tail(second)).toMatchObject({ controller: 'N', actingSeat: 'S', dummy: { seat: 'S' },
      legalCards: [{ id: onlyCard.id }], priorPlan: '按首攻重新估计分布' });
    expect(tail(second).hand.slice().sort()).toEqual(state.hands.N.map(card => card.id).sort());
    for (const seat of ['E', 'W'] as const) {
      expect(state.hands[seat].every(card => !JSON.stringify(tail(second)).includes(JSON.stringify(card.id)))).toBe(true);
    }
  });

  it('keeps a teaching contract separate from bidding promises and carries only visible reservations', async () => {
    let state = teachingTurn();
    const first = observe(state);
    const line = '保留黑桃A，核对出梅花失手后谁能回攻。';
    request.mockResolvedValueOnce({ ok: true, content: JSON.stringify({ action: 'S6', reason: '先忍让', plan: {
      line, keep: ['S14', 'C14', 'S6']
    } }) });
    const decision = await decideFullCloudTurn(first, 'sayc', { timeoutMs, agreementVersion: state.agreementVersion });
    expect(decision).toMatchObject({ action: 'S6', plan: line, planKeeps: ['S14'] });
    expect(JSON.parse(request.mock.calls[0][0][1].content)).toMatchObject({
      auctionSource: 'contract-only', auction: [['S', '3NT'], ['W', 'pass'], ['N', 'pass'], ['E', 'pass']], publicPromises: {}
    });
    expect(JSON.parse(request.mock.calls[0][0][1].content).decisionCard).toMatchObject({
      identity: '你是南家庄家。北家是明手。定约3NT，第1墩第4张。现在轮到你出牌。',
      factsNow: { goal: { declarerNeeds: 9, remainingLossBudget: 4 },
        currentTrick: [['W', 'S13'], ['N', 'S4'], ['E', 'S2']] }
    });
    expect(tail(request.mock.calls[0][0]).planRefresh).toContain('no-plan');
    expect(tail(request.mock.calls[0][0]).playFacts).toMatchObject({ declarerTarget: 9, declarerNeeds: 9 });

    state = playCard(state, 'S', 'S6');
    for (const [seat, id] of [['W', 'S12'], ['N', 'S8'], ['E', 'S3']] as const) state = playCard(state, seat, id);
    request.mockResolvedValueOnce(valid('S7'));
    await decideFullCloudTurn(observe(state), 'sayc', { timeoutMs, agreementVersion: state.agreementVersion,
      plan: decision.plan, planPly: 3, planKeeps: decision.planKeeps });
    const second = tail(request.mock.calls[1][0]);
    expect(second).toMatchObject({ priorPlan: line, priorPlanKeeps: ['S14'] });
    expect(second.planRefresh).toBeUndefined();

    request.mockResolvedValueOnce({ ok: true, content: JSON.stringify({ action: 'S6', reason: '可执行', plan: { keep: ['C14'] } }) });
    await expect(decideFullCloudTurn(first, 'sayc', { timeoutMs, playContext: 'facts-only', plan: line }))
      .resolves.toEqual({ action: 'S6', reason: '可执行' });
    expect(tail(request.mock.calls[2][0]).priorPlan).toBeUndefined();
    expect(tail(request.mock.calls[2][0]).planRefresh).toBeUndefined();
  });

  it('preserves verbatim long assistant content and compacts the outgoing transcript only on explicit context overflow', async () => {
    const state = teachingTurn();
    const reason = '详尽分析。\n'.repeat(1600).trim();
    const plan = '续打计划。\n'.repeat(600).trim();
    const content = ' \n' + JSON.stringify({ action: 'S6', reason, plan }, null, 2) + ' \n';
    request.mockResolvedValueOnce({ ok: true, content });
    const first = await decideFullCloudTurn(observe(state), 'sayc', {
      purpose: 'robot', history: null, agreementVersion: state.agreementVersion, timeoutMs
    });
    expect(first).toMatchObject({ action: 'S6', reason, plan });
    expect(first.history!.messages.at(-1)).toEqual({ role: 'assistant', content });
    expect(first.history!.wire).toBeUndefined();

    let next = playCard(state, 'S', 'S6');
    for (const [seat, id] of [['W', 'S12'], ['N', 'S8'], ['E', 'S3']] as const) next = playCard(next, seat, id);
    const observation = observe(next);
    const options = { history: first.history, purpose: 'robot', agreementVersion: state.agreementVersion, timeoutMs } as const;
    request.mockRejectedValueOnce(new CloudError('quota'));
    await expect(decideFullCloudTurn(observation, 'sayc', options)).rejects.toMatchObject({ code: 'quota' });
    expect(request).toHaveBeenCalledTimes(2);
    const firstAttempt = request.mock.calls[1][0];
    expect(firstAttempt.slice(0, -1)).toEqual(first.history!.messages);
    request.mockRejectedValueOnce(new CloudError('context_length_exceeded')).mockResolvedValueOnce(valid('S7'));
    const second = await decideFullCloudTurn(observation, 'sayc', options);
    expect(request.mock.calls[2][0]).toEqual(firstAttempt);
    const compacted = request.mock.calls[3][0];
    expect(compacted).toHaveLength(2);
    expect(JSON.parse(compacted[1].content)).toMatchObject({
      acceptedActions: ['S6'], playedDelta: [
        ['W', 'S13'], ['N', 'S4'], ['E', 'S2'], ['S', 'S6'], ['W', 'S12'], ['N', 'S8'], ['E', 'S3']
      ], trickWinnersDelta: ['W'], auctionDelta: expect.arrayContaining([['S', '3NT']]),
      decisionCard: { factsNow: {
        hand: expect.arrayContaining(next.hands.S.map(card => card.id)),
        dummy: { seat: 'N', cards: expect.arrayContaining(next.hands.N.map(card => card.id)) }
      } }
    });
    expect(compacted[1].content).not.toContain('详尽分析');
    expect(second.history!.messages.slice(0, -1)).toEqual(firstAttempt);
    expect(second.history!.wire?.messages).toEqual(compacted);
    request.mockResolvedValueOnce(valid('S7'));
    await decideFullCloudTurn(observation, 'sayc', { ...options, history: second.history });
    expect(request.mock.calls[4][0].slice(0, -1)).toEqual([...compacted, second.history!.messages.at(-1)]);
  });

  it('includes only lawful exposed hands and accepts the exact claim or concession offered to a robot', async () => {
    const state = teachingTurn();
    const observation = { ...observe(state) as PlayObservation, exposedHands: [{ seat: 'E' as const, cards: state.hands.E }] };
    const claimOffer = { tricks: 0, line: '本方让出剩余各墩。' };
    const reply = (claim: typeof claimOffer) => ({ ok: true as const, content: JSON.stringify({
      action: 'S6', reason: '核对可见牌与公开已打出的牌', claim
    }) });
    request.mockResolvedValueOnce(reply(claimOffer))
      .mockResolvedValueOnce(reply({ ...claimOffer, line: '其他路线' }))
      .mockResolvedValueOnce(reply(claimOffer));
    const options = { purpose: 'robot', claimOffer, agreementVersion: state.agreementVersion, history: null, timeoutMs } as const;
    await expect(decideFullCloudTurn(observation, 'sayc', options)).resolves.toMatchObject({ action: 'S6', claim: claimOffer });
    const firstPrompt = JSON.parse(request.mock.calls[0][0][1].content);
    expect(firstPrompt).toMatchObject({
      claimOffer, playFacts: { suits: { S: { knownLengths: { E: state.hands.E.filter(card => card.suit === 'S').length } } } },
      decisionCard: { factsNow: { exposedHands: [{ seat: 'E', cards: expect.arrayContaining(state.hands.E.map(card => card.id)) }] } }
    });
    expect(firstPrompt.playFacts.suits.S.knownLengths).not.toHaveProperty('W');
    await expect(decideFullCloudTurn(observation, 'sayc', options)).resolves.not.toHaveProperty('claim');
    await expect(decideFullCloudTurn(observation, 'sayc', { ...options, purpose: 'hint' })).resolves.not.toHaveProperty('claim');
    expect(JSON.parse(request.mock.calls[2][0][1].content)).not.toHaveProperty('claimOffer');
  });

  it.each([
    '{"action":null,"reason":"应答"}', '{"action":"pass","reason":"   "}', '{"action":"pass","reason":"控制\u202e"}',
    '{"action":"pass","reason":"多余字段","plan":"叫牌不接受打牌笔记"}', '```json\n{"action":"pass","reason":"应答"}\n```'
  ])('rejects an unusable answer after one bounded correction', async content => {
    request.mockResolvedValue({ ok: true, content });
    await expect(decideFullCloudTurn(obs('', pointsHand), 'sayc', { timeoutMs })).rejects.toMatchObject({ code: 'invalid_response' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('leaves transport failures and a rejected request reservation to the caller', async () => {
    request.mockRejectedValueOnce(new CloudError('network'));
    const observed = obs('', pointsHand);
    await expect(decideFullCloudTurn(observed, 'sayc', { timeoutMs })).rejects.toMatchObject({ code: 'network' });
    expect(request).toHaveBeenCalledTimes(1);
    await expect(decideFullCloudTurn(observed, 'sayc', { timeoutMs, onRequest: () => { throw new CloudError('limit'); } }))
      .rejects.toMatchObject({ code: 'limit' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('rejects a late response after explicit cancellation', async () => {
    const abort = new AbortController();
    request.mockImplementation(async () => { abort.abort(); return valid('pass'); });
    await expect(decideFullCloudTurn(obs('', pointsHand), 'sayc', { timeoutMs, signal: abort.signal }))
      .rejects.toMatchObject({ code: 'cancelled' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('enforces one absolute deadline even when a transport fails to observe its abort signal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      request.mockResolvedValueOnce(valid('invalid'))
        .mockImplementationOnce(() => new Promise(() => {}));
      const result = decideFullCloudTurn(obs('', pointsHand), 'sayc', { timeoutMs: 50 });
      const rejected = expect(result).rejects.toMatchObject({ code: 'timeout' });
      await vi.advanceTimersByTimeAsync(50);
      await rejected;
      expect(request).toHaveBeenCalledTimes(2);
      expect(request.mock.calls[0][1]?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
