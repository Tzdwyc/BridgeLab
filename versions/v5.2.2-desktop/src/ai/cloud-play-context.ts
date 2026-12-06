import { deck, sortCards } from '../core/deal';
import { trickWinner } from '../core/play';
import { SEATS, SUITS, nextSeat, sideOf, type Card, type PlayedCard, type Seat, type Suit } from '../core/types';
import type { PlayObservation } from './observation';

const cardsHighToLow = sortCards(deck());

export function cloudVisibleDummy(obs: PlayObservation): PlayObservation['dummy'] {
  return (obs.completedTricks.length > 0 || obs.currentTrick.length > 0) && obs.dummy?.seat === obs.contract.dummy
    ? obs.dummy : null;
}

function publicTricks(obs: PlayObservation): PlayedCard[][] {
  return [...obs.completedTricks.map(trick => trick.plays), obs.currentTrick];
}

function publicPlayFacts(tricks: PlayedCard[][]) {
  const played: PlayedCard[] = [];
  const shownVoids: { seat: Seat; suit: Suit; playIndex: number }[] = [];
  for (const plays of tricks) {
    const leadSuit = plays[0]?.card.suit;
    for (const play of plays) {
      if (leadSuit && play.card.suit !== leadSuit
        && !shownVoids.some(voided => voided.seat === play.seat && voided.suit === leadSuit)) {
        shownVoids.push({ seat: play.seat, suit: leadSuit, playIndex: played.length });
      }
      played.push(play);
    }
  }
  return { played, shownVoids };
}

function trickTargets(obs: PlayObservation) {
  const declarerSide = sideOf(obs.contract.declarer);
  const declarerTricks = obs.tricksWon[declarerSide];
  const defenderTricks = obs.tricksWon[declarerSide === 'NS' ? 'EW' : 'NS'];
  const declarerTarget = obs.contract.level + 6;
  const defeatTarget = 14 - declarerTarget;
  return {
    declarerSide, declarerTarget, defeatTarget,
    declarerNeeds: Math.max(0, declarerTarget - declarerTricks),
    defenderNeeds: Math.max(0, defeatTarget - defenderTricks),
    declarerLossBudget: Math.max(0, defeatTarget - 1 - defenderTricks),
    remainingTricks: 13 - declarerTricks - defenderTricks
  };
}

function currentTrickFacts(obs: PlayObservation) {
  const plays = obs.currentTrick;
  const toPlay: Seat[] = [];
  for (let seat = obs.actingSeat; toPlay.length < 4 - plays.length; seat = nextSeat(seat)) toPlay.push(seat);
  if (plays.length === 0) return { leader: obs.actingSeat, toPlay };

  const winner = trickWinner(plays, obs.contract.strain);
  const winningCard = plays.find(play => play.seat === winner)?.card.id;
  return { leader: plays[0].seat, leadSuit: plays[0].card.suit, winner, winningCard, toPlay };
}

interface CloudSuitFacts {
  unplayedCount: number;
  unseenCount: number;
  highestUnseenRank?: number;
  knownLengths: Partial<Record<Seat, number>>;
  shownVoidSeats: Seat[];
  /** Consecutive highest unplayed cards with known owners. Ruffing and entries are still separate. */
  topVisibleCards: { seat: Seat; rank: number }[];
}

export function cloudPlayFacts(obs: PlayObservation) {
  const dummy = cloudVisibleDummy(obs);
  const visibleHands: Partial<Record<Seat, Card[]>> = { [obs.seat]: obs.hand };
  if (dummy && dummy.seat !== obs.seat) visibleHands[dummy.seat] = dummy.cards;
  for (const { seat, cards } of obs.exposedHands ?? []) visibleHands[seat] ??= cards;
  const visibleOwners = new Map<string, Seat>();
  for (const seat of SEATS) for (const card of visibleHands[seat] ?? []) visibleOwners.set(card.id, seat);
  const { played, shownVoids } = publicPlayFacts(publicTricks(obs));
  const playedIds = new Set(played.map(({ card }) => card.id));
  const suits = Object.fromEntries(SUITS.map(suit => {
    const unplayed = cardsHighToLow.filter(card => card.suit === suit && !playedIds.has(card.id));
    const unseen = unplayed.filter(card => !visibleOwners.has(card.id));
    const knownLengths: CloudSuitFacts['knownLengths'] = {};
    for (const seat of SEATS) {
      const hand = visibleHands[seat];
      if (hand) knownLengths[seat] = hand.filter(card => card.suit === suit).length;
    }
    const topVisibleCards: CloudSuitFacts['topVisibleCards'] = [];
    for (const card of unplayed) {
      const seat = visibleOwners.get(card.id);
      if (!seat) break;
      topVisibleCards.push({ seat, rank: card.rank });
    }
    const facts: CloudSuitFacts = {
      unplayedCount: unplayed.length, unseenCount: unseen.length,
      ...(unseen.length && { highestUnseenRank: unseen[0].rank }),
      knownLengths, shownVoidSeats: SEATS.filter(seat => shownVoids.some(voided => voided.suit === suit && voided.seat === seat)),
      topVisibleCards
    };
    return [suit, facts];
  })) as Record<Suit, CloudSuitFacts>;
  const targets = trickTargets(obs);
  const role = sideOf(obs.seat) === targets.declarerSide ? 'declarer' : 'defender';
  return { role, ...targets, suits, currentTrick: currentTrickFacts(obs) };
}

type CloudPlayTrigger = 'no-plan' | 'dummy-open' | 'new-void' | 'kept-card-spent'
  | 'loss-budget-exhausted' | 'contract-resolved';

export function cloudPlayPlanningMoment(obs: PlayObservation, previousPly?: number,
  kept: readonly string[] = []): CloudPlayTrigger[] {
  const { played, shownVoids } = publicPlayFacts(publicTricks(obs));
  const hasPlan = previousPly !== undefined && Number.isSafeInteger(previousPly) && previousPly >= 0 && previousPly <= played.length;
  const start = hasPlan ? previousPly : played.length;
  const reasons: CloudPlayTrigger[] = [];
  const dummy = cloudVisibleDummy(obs);
  if (!hasPlan) reasons.push('no-plan');
  // The opening lead belongs to the previous visibility state, even when this defender led it.
  const ownVisibleTurns = played.slice(1).some(({ seat }) => seat === obs.seat
    || (obs.seat === obs.contract.declarer && seat === dummy?.seat));
  if (dummy && (start === 0 || !hasPlan && !ownVisibleTurns)) reasons.push('dummy-open');
  if (shownVoids.some(({ seat, playIndex }) => playIndex >= start && seat !== obs.seat && seat !== dummy?.seat)) {
    reasons.push('new-void');
  }
  const spentKeptCard = played.slice(start).some(({ seat, card }) =>
    (seat === obs.seat || seat === dummy?.seat) && kept.includes(card.id));
  if (spentKeptCard) reasons.push('kept-card-spent');

  if (hasPlan && Math.floor(start / 4) < obs.completedTricks.length) {
    const { declarerSide, defeatTarget, declarerTarget, defenderNeeds, declarerNeeds } = trickTargets(obs);
    const previousTricks = obs.completedTricks.slice(0, Math.floor(start / 4));
    const previousDeclarer = previousTricks.filter(trick => sideOf(trick.winner) === declarerSide).length;
    const previousDefender = previousTricks.length - previousDeclarer;
    if (defenderNeeds === 1 && previousDefender < defeatTarget - 1) reasons.push('loss-budget-exhausted');
    if ((defenderNeeds === 0 && previousDefender < defeatTarget)
      || (declarerNeeds === 0 && previousDeclarer < declarerTarget)) reasons.push('contract-resolved');
  }
  return reasons;
}
