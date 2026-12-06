import { describe, expect, it } from 'vitest';
import { applyAction, applyCall, applyClaim, assertGameIntegrity, controllerFor, exposeClaimHand, newGameFromDeal, playCard, recordPrefix, replay, toRecord, newGame } from '../src/core/game';
import { deck } from '../src/core/deal';
import { legalCards } from '../src/core/play';
import { PASS, type Call, type GameState, type Strain } from '../src/core/types';
import { certifyClaim, guaranteedClaimTricks } from '../src/controller/claim';
import { observe, type PlayObservation } from '../src/ai/observation';
import { publicPlayKey } from '../src/ai/play-public-model';
import { samplePhysicalDeals } from '../src/ai/play-sampler';
import { replayLine } from '../src/analysis/model';
import { beginDecision, decodeFeedback, FeedbackRecorder } from '../src/diagnostics/feedback';
import { decodeSession, emptySession, encodeSession } from '../src/persistence/session';
import { syntheticCrossruffState } from './fixtures/v321-crossruff';

const bid = (level: number, strain: Strain): Call => ({ kind: 'bid', level, strain });

function southDeclarerAfterLead() {
  let game = newGame(1, 'claim-south-declarer');
  for (const call of [PASS, PASS, bid(1, 'NT'), PASS, PASS, PASS]) game = applyCall(game, game.turn, call);
  game = playCard(game, game.turn, legalCards(game.hands[game.turn], game.currentTrick)[0].id);
  expect(controllerFor(game)).toBe('S');
  return game;
}

function eastDeclarerOnOpeningLead() {
  let game = newGame(1, 'claim-east-declarer');
  for (const call of [PASS, bid(1, 'NT'), PASS, PASS, PASS]) game = applyCall(game, game.turn, call);
  expect(game.turn).toBe('S'); expect(controllerFor(game)).toBe('S');
  return game;
}

function afterHeartRun(northEnding: 'cash' | 'concede' | 'split') {
  const cards = deck();
  const north = cards.filter(card => card.suit === 'H' && card.rank >= (northEnding === 'cash' ? 3 : 4)
    || (northEnding !== 'concede' && card.id === 'C14') || (northEnding === 'concede' && card.id === 'C3')
    || (northEnding !== 'cash' && card.id === 'C2'));
  const east = cards.filter(card => !north.includes(card) && (card.suit === 'H' || card.id === 'C14' || card.id === 'C13'
    || (northEnding === 'split' && card.id === 'C12')));
  east.push(...cards.filter(card => card.suit === 'S').slice(0, 13 - east.length));
  const west = cards.filter(card => card.suit === 'D');
  const south = cards.filter(card => ![...north, ...east, ...west].includes(card));
  const dealer = northEnding === 'concede' ? 'W' : 'N';
  let game = newGameFromDeal(1, `claim-heart-run-${northEnding}`, { N: north, E: east, S: south, W: west }, dealer, 'None');
  for (const call of [bid(1, 'NT'), PASS, PASS, PASS]) game = applyCall(game, game.turn, call);
  if (dealer === 'N') game = playCard(game, 'E', 'H2');
  while (game.completedTricks.length < 11) {
    const legal = legalCards(game.hands[game.turn], game.currentTrick);
    const card = game.turn === 'N' ? legal.filter(value => value.suit === 'H').at(-1)
      : game.turn === 'E' ? legal.find(value => value.suit !== 'C') ?? legal[0] : legal[0];
    game = playCard(game, game.turn, card!.id);
  }
  expect(game.turn).toBe('N');
  return game;
}

const playObservation = (game: GameState) => observe(game) as PlayObservation;

describe('DDS-adjudicated claim settlement', () => {
  it('restores an accepted robot claim and its approval undo without accepting arbitrary robot undo points', () => {
    let game = newGame(1, 'accepted-robot-claim-save');
    for (const call of [bid(1, 'NT'), PASS, PASS, PASS]) game = applyCall(game, game.turn, call);
    const claimant = controllerFor(game);
    expect(claimant).toBe('E');
    const settled = applyClaim(game, claimant, 5);
    const session = { ...emptySession(), game: settled, undo: [2, game.actions.length] };
    expect(decodeSession(encodeSession(session))).toEqual(session);
    expect(() => decodeSession(encodeSession({ ...session, undo: [0, ...session.undo] }))).toThrow('悔牌记录不是玩家决策点');
  });

  it('records an accepted declarer-side claim, scores it, reloads it and preserves unplayed cards', () => {
    const before = southDeclarerAfterLead();
    const claimed = applyClaim(before, 'S', 7);
    expect(claimed.phase).toBe('complete');
    expect(claimed.claim).toEqual({ seat: 'S', tricks: 7, remainingTricks: 13 });
    expect(claimed.tricksWon).toEqual({ NS: 7, EW: 6 });
    expect(claimed.result?.declarerTricks).toBe(7);
    expect(claimed.actions.at(-1)).toEqual({ kind: 'claim', seat: 'S', tricks: 7 });
    expect(Object.values(claimed.hands).flat().length).toBe(51);
    assertGameIntegrity(claimed);
    expect(replay(toRecord(claimed))).toEqual(claimed);
  });

  it('settles a defender-side claim from the claiming partnership perspective', () => {
    const before = eastDeclarerOnOpeningLead();
    const claimed = applyClaim(before, 'S', 4);
    expect(claimed.tricksWon).toEqual({ NS: 4, EW: 9 });
    expect(claimed.result?.declarerTricks).toBe(9);
    assertGameIntegrity(claimed);
  });

  it('converts a DDS declarer total into the guaranteed remaining tricks for either side', () => {
    expect(guaranteedClaimTricks(southDeclarerAfterLead(), 'S', 8)).toBe(8);
    expect(guaranteedClaimTricks(eastDeclarerOnOpeningLead(), 'S', 9)).toBe(4);
  });

  it('rejects out-of-range, out-of-turn and post-settlement claims', () => {
    let beforeLead = newGame(1, 'claim-invalid');
    for (const call of [PASS, PASS, bid(1, 'NT'), PASS, PASS, PASS]) beforeLead = applyCall(beforeLead, beforeLead.turn, call);
    expect(() => applyClaim(beforeLead, 'S', 1)).toThrow('控制者');
    const playable = southDeclarerAfterLead();
    expect(() => applyClaim(playable, 'S', 14)).toThrow('不合法');
    const complete = applyClaim(playable, 'S', 0);
    expect(() => applyClaim(complete, 'S', 0)).toThrow('打牌阶段');
  });

  it('replays cloud claim reasons without restricting their length', () => {
    const before = syntheticCrossruffState();
    const reason = '交叉将吃。'.repeat(50);
    const claimed = applyAction(before, { kind: 'claim', seat: 'N', tricks: 2, robotDecision: { source: 'cloud', controller: 'N', reason } });
    expect(replay(toRecord(claimed)).actions.at(-1)?.robotDecision?.reason).toBe(reason);
  });
});

describe('public disclosure and claim certificates', () => {
  it('keeps only the exposed hand publicly visible after play continues and samples around those cards', () => {
    const start = syntheticCrossruffState();
    const disclosed = exposeClaimHand(start, 'N');
    expect(exposeClaimHand(disclosed, 'N')).toBe(disclosed);
    expect(disclosed.claimExposure).toEqual({ N: start.actions.length });
    expect(publicPlayKey(playObservation(disclosed))).not.toBe(publicPlayKey(playObservation(start)));
    expect(playObservation(start).exposedHands).toBeUndefined();
    const continued = playCard(disclosed, 'N', 'D13');
    const observation = playObservation(continued);
    expect(observation.seat).toBe('E');
    expect(observation.exposedHands).toEqual([{ seat: 'N', cards: continued.hands.N }]);
    expect(observation.exposedHands?.[0].cards.map(card => card.id)).toEqual(['S9']);
    expect(samplePhysicalDeals(observation, 4).samples[0]?.hands.N).toEqual(continued.hands.N);
    expect(replay(toRecord(disclosed))).toEqual(disclosed);
    expect(replay(toRecord(continued))).toEqual(continued);
    expect(decodeSession(encodeSession({ ...emptySession(), game: continued })).game).toEqual(continued);
  });

  it('retains earlier exposure through undo but drops disclosures made at or beyond the restored position', () => {
    const start = syntheticCrossruffState();
    const disclosed = exposeClaimHand(start, 'N');
    const continued = exposeClaimHand(playCard(disclosed, 'N', 'D13'), 'E');
    const record = toRecord(continued);
    expect(replay(recordPrefix(record, disclosed.actions.length)).claimExposure).toBeUndefined();
    expect(replay(recordPrefix(record, continued.actions.length)).claimExposure).toEqual(disclosed.claimExposure);
    expect(replay(recordPrefix(record, continued.actions.length, { includeExposureAtBoundary: true }))).toEqual(continued);
    expect(() => replay({ ...record, claimExposure: { N: record.actions.length + 1 } })).toThrow('超出牌局进度');
    expect(() => replay({ ...record, claimExposure: { N: 0 } })).toThrow('打牌阶段');
    const settled = applyClaim(disclosed, 'N', 2);
    const timeline = replayLine(toRecord(settled));
    expect(timeline.states.at(-2)?.claimExposure).toBeUndefined();
    expect(timeline.states.at(-1)?.claimExposure).toEqual(disclosed.claimExposure);
  });

  it('round-trips diagnostics on either side of a disclosure at the same action index', () => {
    const before = syntheticCrossruffState();
    const disclosed = exposeClaimHand(before, 'N');
    const continued = playCard(disclosed, 'N', 'D13');
    for (const game of [before, disclosed]) {
      const recorder = new FeedbackRecorder();
      expect(recorder.record(beginDecision(game, 'two-over-one'), continued)).toBe(true);
      const bundle = decodeFeedback(JSON.stringify(recorder.bundle(continued)));
      expect(bundle.reasonRecords.map(row => row.observation)).toEqual([playObservation(game)]);
    }
  });

  it('certifies two public crossruffs and does not offer the same claim mid-trick', () => {
    const board = syntheticCrossruffState();
    expect(certifyClaim(playObservation(board))).toEqual({ tricks: 2, line: '北引♦K，南用♠8将吃；南引♣4，北用♠9将吃' });
    expect(certifyClaim(playObservation(playCard(board, 'N', 'D13')))).toBeNull();
  });

  it('certifies mixed-suit no-trump cashers and checks outstanding ruffs in a suit contract', () => {
    const noTrump = playObservation(afterHeartRun('cash'));
    expect(certifyClaim(noTrump)).toMatchObject({ tricks: 2 });
    // Keep the public rank counts and give the unseen diamonds trump priority.
    const diamondTrump = { ...noTrump, contract: { ...noTrump.contract, strain: 'D' as const } };
    expect(certifyClaim(diamondTrump)).toBeNull();
  });

  it('certifies concession or an exact split only once the relevant holdings are public', () => {
    const concede = afterHeartRun('concede');
    expect(certifyClaim(playObservation(concede))).toBeNull();
    const disclosed = exposeClaimHand(concede, 'W');
    expect(certifyClaim(playObservation(disclosed))).toMatchObject({ tricks: 0 });
    expect(applyClaim(disclosed, 'N', 0).claimExposure).toEqual(disclosed.claimExposure);
    const split = afterHeartRun('split');
    expect(certifyClaim(playObservation(split))).toBeNull();
    expect(certifyClaim(playObservation(exposeClaimHand(split, 'E')))).toMatchObject({ tricks: 1 });
  });
});
