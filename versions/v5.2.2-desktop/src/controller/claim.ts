import { deck, sortCards } from '../core/deal';
import { legalCards, trickWinner } from '../core/play';
import { nextSeat, partnerOf, SEATS, sideOf, SUITS, type Card, type GameState, type Hands, type PlayedCard, type Seat, type Strain, type Suit } from '../core/types';
import { controllerFor } from '../core/game';
import { analysisPosition } from '../analysis/adapter';
import { AnalysisClient } from '../analysis/client';
import type { PlayObservation } from '../ai/observation';
import { buildPublicPlayModel } from '../ai/play-public-model';
import { type PlayDecision } from '../ai/play-advisor-types';
import { rankLabel, seatName, suitSymbol } from '../ui/format';

const claimAnalysis = new AnalysisClient();
const robotClaimAnalysis = new AnalysisClient();

interface CashTrick { lead: PlayedCard; response?: PlayedCard; winner: Seat }
interface ProofBudget { remaining: number }
const claimCardLabel = (card: Card) => `${suitSymbol[card.suit]}${rankLabel(card.rank)}`;

function certainWinner(plays: PlayedCard[], threats: Card[], opponent: Seat, trump: Strain): Seat | null {
  if (threats.some(card => trickWinner([...plays, { seat: opponent, card }], trump) === opponent)) return null;
  return trickWinner(plays, trump);
}

/** Search for one fixed line that wins against every possible distribution and discard. */
function cashLine(leader: Seat, hand: Card[], partnerHand: Card[] | null, outside: Card[], trump: Strain, budget: ProofBudget): CashTrick[] | null {
  const outsideCounts = Object.fromEntries(SUITS.map(suit => [suit, outside.filter(card => card.suit === suit).length])) as Record<Suit, number>;
  const rounds: Record<Suit, number> = { C: 0, D: 0, H: 0, S: 0 };
  const search = (seat: Seat, cards: Card[], partnerCards: Card[] | null): CashTrick[] | null => {
    if (!cards.length) return [];
    if (--budget.remaining < 0) return null;
    // A round forces at least one outstanding card of the led suit whenever any are left.
    // Until the entire suit must be exhausted, assume any outside rank can still be held.
    const threats = outside.filter(card => rounds[card.suit] < outsideCounts[card.suit]);
    for (const card of sortCards(cards)) {
      const lead: PlayedCard = { seat, card };
      for (const follow of partnerCards ? legalCards(partnerCards, [lead]) : [undefined]) {
        const response = follow ? { seat: partnerOf(seat), card: follow } : undefined;
        const winner = certainWinner(response ? [lead, response] : [lead], threats, nextSeat(seat), trump);
        if (!winner) continue;
        const left = cards.filter(value => value.id !== card.id);
        const otherLeft = partnerCards?.filter(value => value.id !== follow?.id) ?? null;
        rounds[card.suit]++;
        const next = winner === seat ? search(winner, left, otherLeft) : otherLeft && search(winner, otherLeft, left);
        rounds[card.suit]--;
        if (next) return [{ lead, response, winner }, ...next];
      }
    }
    return null;
  };
  return search(leader, hand, partnerHand);
}

function describeCashLine(line: CashTrick[], trump: Strain): string {
  return line.map(({ lead, response, winner }) => {
    if (!response || winner === lead.seat) return `${seatName[lead.seat]}兑现${claimCardLabel(lead.card)}${response ? `，${seatName[response.seat]}出${claimCardLabel(response.card)}` : ''}`;
    const move = response.card.suit === trump && lead.card.suit !== trump ? '将吃' : '赢进';
    return `${seatName[lead.seat]}引${claimCardLabel(lead.card)}，${seatName[winner]}用${claimCardLabel(response.card)}${move}`;
  }).join('；');
}

function cannotWinATrick(observation: PlayObservation, knownHands: Partial<Hands>, outstanding: Card[], voids: Record<Seat, Suit[]>, budget: ProofBudget): boolean {
  const { actingSeat, contract: { strain } } = observation;
  const first = nextSeat(actingSeat), second = partnerOf(first), partner = partnerOf(actingSeat);
  const firstHand = knownHands[first], secondHand = knownHands[second];
  if (!firstHand || !secondHand) return false;
  const theirCards = new Set([...firstHand, ...secondHand].map(card => card.id));
  const outside = outstanding.filter(card => !theirCards.has(card.id));
  const ledByUs = new Set(observation.actingHand.map(card => card.id));
  const partnerHand = knownHands[partner];
  const partnerPool = outside.filter(card => !ledByUs.has(card.id) && !voids[partner].includes(card.suit));
  return observation.legalCards.every(card => {
    const lead: PlayedCard = { seat: actingSeat, card };
    const partnerOptions = partnerHand ? legalCards(partnerHand, [lead]) : partnerPool;
    const nextOutside = outside.filter(value => value.id !== card.id);
    return legalCards(firstHand, [lead]).some(response => legalCards(secondHand, [lead]).some(follow => {
      if (--budget.remaining < 0) return false;
      const winner = certainWinner([lead, { seat: first, card: response }, { seat: second, card: follow }], partnerOptions, partner, strain);
      if (!winner || winner === actingSeat) return false;
      const firstLeft = firstHand.filter(value => value.id !== response.id);
      const secondLeft = secondHand.filter(value => value.id !== follow.id);
      return (winner === first ? cashLine(first, firstLeft, secondLeft, nextOutside, strain, budget)
        : cashLine(second, secondLeft, firstLeft, nextOutside, strain, budget)) !== null;
    }));
  });
}

/** Exact search is small enough here because all four remaining hands are public and at most three tricks remain. */
function solveKnownEnding(hands: Hands, leader: Seat, trump: Strain): { tricks: number; line: string } {
  const friendly = sideOf(leader);
  const afterCard = (remaining: Hands, trick: PlayedCard[], play: PlayedCard): number => {
    const nextHands = { ...remaining, [play.seat]: remaining[play.seat].filter(card => card.id !== play.card.id) };
    const nextTrick = [...trick, play];
    if (nextTrick.length < 4) return count(nextHands, nextTrick, nextSeat(play.seat));
    const winner = trickWinner(nextTrick, trump);
    return Number(sideOf(winner) === friendly) + count(nextHands, [], winner);
  };
  const count = (remaining: Hands, trick: PlayedCard[], seat: Seat): number => {
    const options = legalCards(remaining[seat], trick);
    if (!options.length) return 0;
    const scores = options.map(card => afterCard(remaining, trick, { seat, card }));
    return sideOf(seat) === friendly ? Math.max(...scores) : Math.min(...scores);
  };
  const leads = sortCards(hands[leader]).map(card => ({ card, tricks: afterCard(hands, [], { seat: leader, card }) }));
  const best = leads.reduce((first, lead) => lead.tricks > first.tricks ? lead : first);
  return { tricks: best.tricks, line: best.tricks ? `先引${claimCardLabel(best.card)}，按对方最佳应对仍可拿${best.tricks}墩。`
    : '四家余牌均已明确，无论首引哪张，对方都能拿下余墩。' };
}

/** Certify a sweep or concession from the hands, plays and disclosures visible to the actor. */
export function certifyClaim(observation: PlayObservation): { tricks: number; line: string } | null {
  const remaining = 13 - observation.completedTricks.length;
  if (observation.currentTrick.length || remaining < 1 || observation.legalCards.length !== remaining) return null;
  const model = buildPublicPlayModel(observation);
  const { knownHands } = model;
  if (SEATS.some(seat => model.remainingCounts[seat] !== remaining || model.playedBySeat[seat].length + remaining !== 13)) return null;
  const played = new Set(model.playedIds);
  const outstanding = deck().filter(card => !played.has(card.id));
  const unknown = SEATS.filter(seat => !knownHands[seat]);
  if (unknown.length === 1) {
    const known = new Set(SEATS.flatMap(seat => (knownHands[seat] ?? []).map(card => card.id)));
    knownHands[unknown[0]] = outstanding.filter(card => !known.has(card.id));
  }
  const { actingSeat, actingHand, contract: { strain } } = observation;
  const partnerHand = knownHands[partnerOf(actingSeat)] ?? null;
  const friendly = new Set([...actingHand, ...(partnerHand ?? [])].map(card => card.id));
  const budget = { remaining: 5000 };
  const line = cashLine(actingSeat, actingHand, partnerHand, outstanding.filter(card => !friendly.has(card.id)), strain, budget);
  if (line) return { tricks: remaining, line: describeCashLine(line, strain) };
  if (remaining <= 3 && unknown.length <= 1) return solveKnownEnding(knownHands as Hands, actingSeat, strain);
  if (cannotWinATrick(observation, knownHands, outstanding, model.voids, budget)) return { tricks: 0, line: '无论首引哪张，对方都能赢进并拿下余墩。' };
  return null;
}

export function guaranteedClaimTricks(game: GameState, claimant: Seat, declarerTricks: number): number {
  if (game.phase !== 'play' || !game.contract || controllerFor(game) !== claimant) throw new Error('当前不能声称');
  if (!Number.isInteger(declarerTricks) || declarerTricks < 0 || declarerTricks > 13) throw new Error('DDS 声称结果无效');
  const claimantSide = sideOf(claimant);
  const finalForClaimant = sideOf(game.contract.declarer) === claimantSide ? declarerTricks : 13 - declarerTricks;
  const guaranteed = finalForClaimant - game.tricksWon[claimantSide];
  const remaining = 13 - game.completedTricks.length;
  if (!Number.isInteger(guaranteed) || guaranteed < 0 || guaranteed > remaining) throw new Error('DDS 声称结果超出剩余墩数');
  return guaranteed;
}

/** Exact four-hand adjudication is isolated from normal limited-information robot strategy. */
export async function adjudicateClaim(game: GameState, claimant: Seat): Promise<number> {
  const result = await claimAnalysis.solve(analysisPosition(game));
  return guaranteedClaimTricks(game, claimant, result.declarerTricks);
}

export interface RobotClaimSuggestion { seat: Seat; tricks: number; remainingTricks: number; publicKey: string }

/** Full-deal analysis may only approve or suppress the existing proposal. */
export async function verifyRobotClaim(game: GameState, proposal: RobotClaimSuggestion, cardId: string | undefined, signal: AbortSignal): Promise<boolean> {
  try {
    const result = await robotClaimAnalysis.solve(analysisPosition(game), signal);
    return guaranteedClaimTricks(game, proposal.seat, result.declarerTricks) === proposal.tricks
      && (cardId === undefined || result.candidates.some(candidate => candidate.cardId === cardId && candidate.declarerTricks === result.declarerTricks));
  } catch {
    return false;
  }
}

/** Robot proposals use only the sampled public-information decision, never the real hidden hands. */
export function suggestRobotClaim(game: GameState, decision: PlayDecision | null): RobotClaimSuggestion | null {
  if (game.phase !== 'play' || !game.contract || !decision || decision.engine !== 'sampled-dds' || decision.fallback || decision.sampleCount < 8) return null;
  const selected = decision.candidates.find(candidate => candidate.cardId === decision.cardId);
  if (!selected || selected.support !== decision.sampleCount || selected.worstDeclarerTricks !== selected.bestDeclarerTricks) return null;
  const seat = controllerFor(game); const claimantSide = sideOf(seat); const declaringSide = sideOf(game.contract.declarer);
  const finalForClaimant = claimantSide === declaringSide ? selected.worstDeclarerTricks : 13 - selected.bestDeclarerTricks;
  const tricks = finalForClaimant - game.tricksWon[claimantSide];
  const remainingTricks = 13 - game.completedTricks.length;
  if (!Number.isInteger(tricks) || tricks < 0 || tricks > remainingTricks) return null;
  // Avoid noisy early claims: either the robot can take everything, or five or fewer tricks remain.
  if (tricks !== remainingTricks && remainingTricks > 5) return null;
  return { seat, tricks, remainingTricks, publicKey: decision.publicKey };
}
