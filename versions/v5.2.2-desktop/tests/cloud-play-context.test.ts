import { describe, expect, it } from 'vitest';
import { cloudPlayFacts, cloudPlayPlanningMoment } from '../src/ai/cloud-play-context';
import { observe, type PlayObservation } from '../src/ai/observation';
import { applyCall, newGameFromDeal, playCard } from '../src/core/game';
import { legalCards } from '../src/core/play';
import { PASS, SEATS, type GameState, type Hands } from '../src/core/types';
import { PLAY_LESSONS } from '../src/tutorial/content/play';
import { parseHolding } from '../src/tutorial/teaching-deal';
import { syntheticCrossruffState } from './fixtures/v321-crossruff';

const observed = (state: GameState) => observe(state) as PlayObservation;
const play = (state: GameState, ...cardIds: string[]) => cardIds.reduce((game, cardId) => playCard(game, game.turn, cardId), state);
const followFirstLegal = (state: GameState) => play(state, legalCards(state.hands[state.turn], state.currentTrick)[0].id);

function p07() {
  const { practice } = PLAY_LESSONS.find(lesson => lesson.id === 'p07')!;
  const hands = Object.fromEntries(SEATS.map(seat => [seat, parseHolding(practice.hands[seat])])) as Hands;
  let game = newGameFromDeal(7, practice.id, hands, practice.dealer, practice.vulnerability);
  game = applyCall(game, game.turn, { kind: 'bid', level: 3, strain: 'NT' });
  for (let i = 0; i < 3; i++) game = applyCall(game, game.turn, PASS);
  return game;
}

describe('public facts for cloud play', () => {
  it('describes the p07 hold-up decision without assuming the actual spade split', () => {
    const firstDummyTurn = play(p07(), 'S13');
    expect(cloudPlayPlanningMoment(observed(firstDummyTurn))).toEqual(['no-plan', 'dummy-open']);
    const state = play(firstDummyTurn, 'S4', 'S2');
    const obs = observed(state);
    const before = structuredClone(obs);
    const facts = cloudPlayFacts(obs);
    expect(facts).toMatchObject({ role: 'declarer', declarerSide: 'NS', declarerTarget: 9, defeatTarget: 5,
      declarerNeeds: 9, defenderNeeds: 5, declarerLossBudget: 4, remainingTricks: 13 });
    expect(facts.suits.S).toEqual({ unplayedCount: 10, unseenCount: 6, highestUnseenRank: 12,
      knownLengths: { N: 1, S: 3 }, shownVoidSeats: [], topVisibleCards: [{ seat: 'S', rank: 14 }] });
    expect(facts.currentTrick).toEqual({ leader: 'W', leadSuit: 'S', winner: 'W', winningCard: 'S13', toPlay: ['S'] });
    expect(cloudPlayPlanningMoment(obs)).toEqual(['no-plan']);
    expect(cloudPlayPlanningMoment(obs, 1, ['S14'])).toEqual([]);
    expect(obs).toEqual(before);
  });

  it('counts hidden partnership cards for the defense and ignores untrusted hands', () => {
    const state = p07();
    const start = observed(state);
    const defense = cloudPlayFacts(start);
    expect(defense.role).toBe('defender');
    expect(defense.suits.S).toMatchObject({ unplayedCount: 13, unseenCount: 8, knownLengths: { W: 5 }, topVisibleCards: [] });
    expect(defense.suits.S.knownLengths).toEqual({ W: 5 });
    expect(defense.currentTrick).toEqual({ leader: 'W', toPlay: ['W', 'N', 'E', 'S'] });
    expect(cloudPlayFacts({ ...start, actingHand: state.hands.E, legalCards: state.hands.S,
      dummy: { seat: 'N', cards: state.hands.N } })).toEqual(defense);

    const thirdHandState = play(state, 'S13', 'S4');
    const thirdHand = observed(thirdHandState);
    const thirdHandFacts = cloudPlayFacts(thirdHand);
    expect(thirdHandFacts.suits.S).toMatchObject({ unplayedCount: 11, unseenCount: 7, knownLengths: { N: 1, E: 3 } });
    expect(thirdHandFacts.suits.S.knownLengths).toEqual({ N: 1, E: 3 });
    expect(cloudPlayFacts({ ...thirdHand, actingHand: thirdHandState.hands.S, legalCards: thirdHandState.hands.W })).toEqual(thirdHandFacts);
    expect(cloudPlayFacts({ ...thirdHand, dummy: { seat: 'S', cards: thirdHandState.hands.S } }))
      .toEqual(cloudPlayFacts({ ...thirdHand, dummy: null }));
    const dummyTurn = observed(play(state, 'S13'));
    expect(cloudPlayFacts({ ...dummyTurn, actingHand: state.hands.W, legalCards: state.hands.E })).toEqual(cloudPlayFacts(dummyTurn));
  });

  it('updates only from public shows-out and known cards actually used', () => {
    const thirdLead = play(p07(), 'S13', 'S4', 'S2', 'S6', 'S12', 'S8', 'S3', 'S7', 'S11', 'C8', 'S10');
    const thirdFacts = cloudPlayFacts(observed(thirdLead));
    expect(thirdFacts.suits.S).toMatchObject({ unplayedCount: 3, unseenCount: 2, knownLengths: { N: 0, S: 1 },
      shownVoidSeats: ['N'], topVisibleCards: [{ seat: 'S', rank: 14 }] });
    expect(cloudPlayPlanningMoment(observed(thirdLead), 7, ['S14'])).toEqual([]);

    const aceSpent = play(thirdLead, 'S14');
    expect(cloudPlayPlanningMoment(observed(aceSpent), 11, ['S14'])).toEqual(['kept-card-spent']);
    expect(cloudPlayPlanningMoment(observed(aceSpent), 12, ['S14'])).toEqual([]);
    const fourthTrick = followFirstLegal(play(aceSpent, 'C5', 'C14', 'C9'));
    const firstShowOut = followFirstLegal(play(fourthTrick, 'S9', 'H11'));
    expect(cloudPlayFacts(observed(firstShowOut)).suits.S).toMatchObject({ unseenCount: 1, shownVoidSeats: ['N', 'E'] });
    expect(cloudPlayPlanningMoment(observed(firstShowOut), 11, ['S14'])).toEqual(['new-void', 'kept-card-spent']);
    expect(cloudPlayPlanningMoment(observed(firstShowOut), 19)).toEqual([]);

    const noLossesLeft = play(firstShowOut, 'H6', 'S5');
    expect(cloudPlayFacts(observed(noLossesLeft))).toMatchObject({ defenderNeeds: 1, declarerLossBudget: 0 });
    expect(cloudPlayPlanningMoment(observed(noLossesLeft), 19)).toEqual(['loss-budget-exhausted']);
    const down = followFirstLegal(play(followFirstLegal(play(noLossesLeft, 'H12')), 'H7'));
    expect(cloudPlayFacts(observed(down))).toMatchObject({ defenderNeeds: 0, declarerLossBudget: 0 });
    expect(cloudPlayPlanningMoment(observed(down), 21)).toEqual(['contract-resolved']);
  });

  it('counts the reconstructed board 22 trumps and recognizes a ruff in progress', () => {
    const state = syntheticCrossruffState();
    const facts = cloudPlayFacts(observed(state));
    expect(facts).toMatchObject({ declarerTarget: 10, defeatTarget: 4, declarerNeeds: 2, defenderNeeds: 1,
      declarerLossBudget: 0, remainingTricks: 2 });
    expect(facts.suits.S).toMatchObject({ unplayedCount: 2, unseenCount: 0, knownLengths: { N: 1, S: 1 },
      topVisibleCards: [{ seat: 'N', rank: 9 }, { seat: 'S', rank: 8 }] });
    expect(facts.suits.D).toMatchObject({ unseenCount: 4, knownLengths: { N: 1, S: 0 }, shownVoidSeats: ['S'] });
    const ruffing = play(state, 'D13', 'D10', 'S8');
    expect(cloudPlayFacts(observed(ruffing)).currentTrick)
      .toEqual({ leader: 'N', leadSuit: 'D', winner: 'S', winningCard: 'S8', toPlay: ['W'] });
    const next = play(ruffing, 'D12');
    expect(cloudPlayPlanningMoment(observed(next), 46, ['S8', 'S9'])).toEqual(['kept-card-spent']);
  });
});
