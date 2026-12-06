import { deck } from '../core/deal';
import { legalCards, trickWinner } from '../core/play';
import { SEATS, nextSeat, partnerOf, sideOf, type Card, type Hands, type PlayedCard, type Seat } from '../core/types';
import { type PlayObservation, type PublicCardingContext } from './observation';

export const ATTITUDE_AGREEMENT = 'attitude-first-follow-v1' as const;
export const LOCAL_CARDING: PublicCardingContext = { agreement: ATTITUDE_AGREEMENT, robotSeats: ['N', 'E', 'W'] };
export const REFERENCE_CARDING: PublicCardingContext = { agreement: ATTITUDE_AGREEMENT, robotSeats: [...SEATS] };

export interface AttitudeSend {
  opportunity: boolean;
  emitted: boolean;
  changed: boolean;
  cardId: string;
}
export interface AttitudeRead {
  opportunity: boolean;
  informative: boolean;
  weight: number;
}

function active(obs: PlayObservation): boolean { return obs.carding?.agreement === ATTITUDE_AGREEMENT; }
const activationPly = (obs: PlayObservation) => Math.max(0, Math.min(52, Math.floor(obs.carding?.fromPlayPly ?? 0)));
export function cardingContextKey(obs: PlayObservation): string {
  return JSON.stringify([active(obs) ? ATTITUDE_AGREEMENT : 'none',
    active(obs) ? SEATS.filter(seat => obs.carding!.robotSeats.includes(seat)) : [], active(obs) ? activationPly(obs) : 0]);
}
const publicPlays = (obs: PlayObservation) => [...obs.completedTricks.flatMap(trick => trick.plays), ...obs.currentTrick];
const followsPartner = (plays: PlayedCard[], actor: Seat, trump: string) => plays.length >= 3
  && plays[0].seat === partnerOf(actor) && plays[2].seat === actor
  && plays[2].card.suit === plays[0].card.suit && plays[0].card.suit !== trump;

/** One publicly identifiable opportunity; an unsafe/forced first follow consumes it too. */
export function isAttitudeOpportunity(obs: PlayObservation): boolean {
  const prefix = obs.currentTrick;
  return active(obs) && sideOf(obs.actingSeat) !== sideOf(obs.contract.declarer)
    && obs.completedTricks.length * 4 + prefix.length >= activationPly(obs)
    && prefix.length === 2 && prefix[0].seat === partnerOf(obs.actingSeat)
    && prefix[0].card.suit !== obs.contract.strain
    && obs.legalCards.every(card => card.suit === prefix[0].card.suit)
    && !obs.completedTricks.some(trick => followsPartner(trick.plays, obs.actingSeat, obs.contract.strain));
}

/** Structural bridge rank equivalence, independent of a sampled DDS mean. */
export function physicallyEquivalentSpots(obs: PlayObservation, first: Card, second: Card): boolean {
  if (first.suit !== second.suit || first.rank > 9 || second.rank > 9 || first.suit === obs.contract.strain) return false;
  const accounted = new Set([...obs.actingHand, ...publicPlays(obs).map(play => play.card)].map(card => card.id));
  for (let rank = Math.min(first.rank, second.rank) + 1; rank < Math.max(first.rank, second.rank); rank++) {
    if (!accounted.has(`${first.suit}${rank}`)) return false;
  }
  return true;
}

function preservesStopper(obs: PlayObservation, card: Card): boolean {
  const played = new Set(publicPlays(obs).map(play => play.card.id));
  const stopper = (cards: Card[], extra?: Card) => {
    const suit = cards.filter(value => value.suit === card.suit);
    if (!suit.length) return false;
    const held = new Set(cards.map(value => value.id));
    let missing = 0;
    for (let rank = Math.max(...suit.map(value => value.rank)) + 1; rank <= 14; rank++) {
      const id = `${card.suit}${rank}`;
      if (!held.has(id) && !played.has(id) && extra?.id !== id) missing++;
    }
    return suit.length > missing;
  };
  return !stopper(obs.actingHand) || stopper(obs.actingHand.filter(value => value.id !== card.id), card);
}

function samePublicWinner(obs: PlayObservation, first: Card, second: Card): boolean {
  const after = (card: Card) => [...obs.currentTrick, { seat: obs.actingSeat, card }];
  if (trickWinner(after(first), obs.contract.strain) !== trickWinner(after(second), obs.contract.strain)) return false;
  const fourth = nextSeat(obs.actingSeat);
  let possible: Card[];
  if (obs.dummy?.seat === fourth) possible = legalCards(obs.dummy.cards, after(first));
  else {
    // A conservative superset: an unknown fourth hand may be void even without a prior void observation.
    const known = new Set([...obs.actingHand, ...(obs.dummy?.cards ?? []), ...publicPlays(obs).map(play => play.card)].map(card => card.id));
    const voids = new Set(obs.completedTricks.filter(trick => trick.plays.some(play => play.seat === fourth
      && play.card.suit !== trick.plays[0].card.suit)).map(trick => trick.plays[0].card.suit));
    possible = deck().filter(card => !known.has(card.id) && !voids.has(card.suit));
  }
  return possible.every(card => trickWinner([...after(first), { seat: fourth, card }], obs.contract.strain)
    === trickWinner([...after(second), { seat: fourth, card }], obs.contract.strain));
}

function safeBlock(obs: PlayObservation, baseline: Card): Card[] {
  if (!preservesStopper(obs, baseline)) return [];
  return obs.legalCards.filter(card => physicallyEquivalentSpots(obs, baseline, card)
    && preservesStopper(obs, card) && samePublicWinner(obs, baseline, card)).sort((a, b) => a.rank - b.rank);
}

/** Only switches within the formal choice's structurally equivalent, tactically protected block. */
export function sendAttitude(obs: PlayObservation, preferredCardId: string): AttitudeSend {
  const neutral = { opportunity: false, emitted: false, changed: false, cardId: preferredCardId };
  if (!isAttitudeOpportunity(obs) || !obs.carding!.robotSeats.includes(obs.actingSeat)) return neutral;
  const preferred = obs.legalCards.find(card => card.id === preferredCardId);
  if (!preferred) return neutral;
  const block = safeBlock(obs, preferred);
  if (block.length < 2) return { ...neutral, opportunity: true };
  const encourage = obs.actingHand.some(card => card.suit === preferred.suit && card.rank >= 12);
  const cardId = (encourage ? block[block.length - 1] : block[0]).id;
  return { opportunity: true, emitted: true, changed: cardId !== preferredCardId, cardId };
}

/** Rebuild only the hypothetical sender hand, public dummy, and public prefix at the observed play. */
export function historicalSenderObservation(obs: PlayObservation, hands: Hands, trickIndex: number): PlayObservation | null {
  const tricks: PlayedCard[][] = [...obs.completedTricks.map(trick => trick.plays), obs.currentTrick];
  const target = tricks[trickIndex];
  if (!target || target.length < 3) return null;
  const sender = target[2].seat;
  const later = tricks.slice(trickIndex).flatMap((plays, index) => index === 0 ? plays.slice(2) : plays);
  const atTime = (seat: Seat) => [...hands[seat], ...later.filter(play => play.seat === seat).map(play => play.card)];
  const actingHand = atTime(sender);
  const completedTricks = obs.completedTricks.slice(0, trickIndex);
  const won = { NS: 0, EW: 0 };
  completedTricks.forEach(trick => won[sideOf(trick.winner)]++);
  const currentTrick = target.slice(0, 2);
  return { phase: 'play', board: obs.board, seat: sender, actingSeat: sender, vulnerability: obs.vulnerability,
    auction: obs.auction, hand: actingHand, actingHand, legalCards: legalCards(actingHand, currentTrick),
    contract: obs.contract, dummy: obs.dummy ? { seat: obs.dummy.seat, cards: atTime(obs.dummy.seat) } : null,
    currentTrick, completedTricks, tricksWon: won,
    handSizes: Object.fromEntries(SEATS.map(seat => [seat, atTime(seat).length])) as Record<Seat, number>, carding: obs.carding };
}

/** Soft convention compatibility per hypothetical world, never an inferred real hidden intention. */
export function readAttitude(obs: PlayObservation, hands: Hands): AttitudeRead {
  const neutral = { opportunity: false, informative: false, weight: 1 };
  const partner = partnerOf(obs.actingSeat);
  if (!active(obs) || sideOf(obs.actingSeat) === sideOf(obs.contract.declarer)
    || !obs.carding!.robotSeats.includes(partner)) return neutral;
  const tricks = [...obs.completedTricks.map(trick => trick.plays), obs.currentTrick];
  const index = tricks.findIndex(plays => followsPartner(plays, partner, obs.contract.strain));
  if (index < 0 || index * 4 + 2 < activationPly(obs)) return neutral;
  const historical = historicalSenderObservation(obs, hands, index);
  if (!historical || !isAttitudeOpportunity(historical)) return neutral;
  const observed = tricks[index][2].card;
  const block = safeBlock(historical, observed);
  if (block.length < 2) return { ...neutral, opportunity: true };
  const low = block[0], high = block[block.length - 1];
  if (observed.id !== low.id && observed.id !== high.id) return { ...neutral, opportunity: true };
  const encourage = historical.actingHand.some(card => card.suit === observed.suit && card.rank >= 12);
  const matches = observed.id === (encourage ? high.id : low.id);
  return { opportunity: true, informative: true, weight: matches ? 1.1 : 0.9 };
}
