/** Phase contracts use only public rank gaps and the two visible declaring hands. */
import type { PlayObservation } from '../../observation';
import { partnerOf, sideOf, SUITS, type Card } from '../../../core/types';
import { publicFacts, publicPlays, type Action, type Facts } from './route-core.mjs';
import type { PlanSpec, OrdinaryChoiceResult } from './policies';

const low = (a: Card, b: Card): number => a.rank - b.rank || a.id.localeCompare(b.id);
const high = (a: Card, b: Card): number => -low(a, b);
export type ProgramStage = 'establish-gap' | 'unblock-short' | 'cash-long';
export interface PhaseAction { action: Action | null; stage: ProgramStage; invalid?: string }

function dangerThreat(o: PlayObservation, f: Facts, spec: PlanSpec): number {
  const si = SUITS.indexOf(spec.suit!), holders = f.opponents.filter(s => !(f.voids[s] & (1 << si)));
  if (holders.length !== 1) return 0;
  const other = f.opponents.find(s => s !== holders[0])!;
  return SUITS.filter(s => s !== spec.suit && (f.voids[other] & (1 << SUITS.indexOf(s))))
    .reduce((n, s) => n + f.outside(s).filter(c => c.rank > Math.max(1,
      ...f.team.flatMap(seat => f.topFor(s, seat)).map(c => c.rank))).length, 0);
}

/** Independent inception contract: the retained in-suit master is the return bridge. */
export function reserveControlSpecs(o: PlayObservation, anchor: PlanSpec): PlanSpec[] {
  const f = publicFacts(o), result: PlanSpec[] = [];
  const loserBudget = 13 - (o.contract.level + 6) - o.tricksWon[sideOf(f.opponents[0])];
  if (loserBudget < 1) return result;
  for (const suit of SUITS) for (const longSeat of f.team) {
    const shortSeat = partnerOf(longSeat), L = f.topFor(suit, longSeat), S = f.topFor(suit, shortSeat);
    if (L.length < 4 || L.length < S.length + 1 || L.length + S.length < 6) continue;
    const reserved = L.filter(f.master).sort(high)[0];
    if (!reserved) continue;
    const others = [...L, ...S].filter(c => c.id !== reserved.id).sort(high);
    const highestOther = others[0];
    if (!highestOther || highestOther.rank < 10) continue;
    const gap = f.outside(suit).filter(c => c.rank > highestOther.rank && c.rank < reserved.rank);
    if (gap.length !== 1) continue;
    const outsideAfterGap = f.outside(suit).filter(c => c.id !== gap[0].id);
    const ceilingAfterGap = Math.max(1, ...outsideAfterGap.map(c => c.rank));
    const establishment = others.filter(c => c.rank > ceilingAfterGap && c.rank < gap[0].rank);
    if (establishment.length < 2) continue;
    const spec: PlanSpec = { ...anchor, kind: 'long-suit', mode: 'reserve-control', suit, longSeat,
      id: `long-suit:reserve-control:${suit}:${longSeat}:${anchor.rootHistory.length}`,
      resources: { targetCardIds: [...L, ...S].map(c => c.id), entryIds: [], entryLeadIds: [],
        publicControlIds: [reserved.id], conditionalSetupLosers: 1,
        gapCardIds: gap.map(c => c.id), reservedMasterId: reserved.id,
        establishmentCardIds: establishment.map(c => c.id), projectedLongWinners: L.length - 1,
        assumptions: ['Exactly one publicly unseen intermediate control is pressured while the in-suit top master is retained.'],
        risks: ['A defensive duck or side-suit return can change access; defender length is not known.',
          'Control retention is a single-dummy heuristic, not an all-layout guarantee.'] } };
    if (dangerThreat(o, f, spec) >= loserBudget) continue;
    if (reserveControlAction(o, f, spec).action) result.push(spec);
  }
  return result.sort((a, b) => (b.resources!.projectedLongWinners - a.resources!.projectedLongWinners) ||
    SUITS.indexOf(a.suit!) - SUITS.indexOf(b.suit!) || f.team.indexOf(a.longSeat!) - f.team.indexOf(b.longSeat!));
}

/** Safe active cash is a phase contract; it does not require a future outside entry. */
export function activeTargetCash(o: PlayObservation, f: Facts, spec: PlanSpec): Action | null {
  const L = f.topFor(spec.suit!, spec.longSeat!), S = f.topFor(spec.suit!, partnerOf(spec.longSeat!));
  const emit = (c: Card, reason: string): Action => ({ cardId: c.id, kind: 'phase-safe-target-cash', reason });
  if (!o.currentTrick.length && o.actingSeat === spec.longSeat) {
    const c = o.legalCards.filter(c => c.suit === spec.suit && f.master(c) &&
      (!S.length || S.some(d => d.rank < c.rank))).sort(low)[0];
    if (c) return emit(c, 'already-in-long-hand-cash-public-master-with-low-partner-follow');
  }
  const lead = o.currentTrick[0];
  if (lead?.seat === spec.longSeat && lead.card.suit === spec.suit && f.master(lead.card) &&
      o.actingSeat === partnerOf(spec.longSeat!) &&
      o.currentTrick.every(p => p.card.suit !== spec.suit || p.card.rank <= lead.card.rank)) {
    const below = o.legalCards.filter(c => c.suit === spec.suit && c.rank < lead.card.rank);
    const futureLongHigh = Math.max(1, ...L.map(c => c.rank));
    const removableBlocker = below.filter(c => f.master(c) && c.rank > futureLongHigh).sort(high)[0];
    const c = removableBlocker ?? below.sort(low)[0];
    if (c && L.length) return emit(c, removableBlocker
      ? 'release-short-control-under-guaranteed-long-winner-before-it-blocks-tail'
      : 'follow-low-to-retain-long-hand-lead-for-target-cash-phase');
  }
  return null;
}

export function reserveControlAction(o: PlayObservation, f: Facts, spec: PlanSpec, fallbackCardId?: string, ordinaryChoice?: () => OrdinaryChoiceResult): PhaseAction {
  const suit = spec.suit!, longSeat = spec.longSeat!, shortSeat = partnerOf(longSeat);
  const L = f.topFor(suit, longSeat), S = f.topFor(suit, shortSeat), legal = o.legalCards.filter(c => c.suit === suit);
  const reservedId = spec.resources!.reservedMasterId!, reserve = L.find(c => c.id === reservedId);
  const played = new Set(publicPlays(o).map(p => p.card.id));
  const gapUnseen = spec.resources!.gapCardIds!.some(id => !played.has(id));
  const tail = L.filter(c => c.id !== reservedId), tailHigh = Math.max(1, ...tail.map(c => c.rank));
  const shortBlockers = S.filter(c => f.master(c) && c.rank > tailHigh);
  const hardReturn = SUITS.some(s => s !== suit && f.topFor(s, longSeat)
    .some(c => f.master(c) && f.topFor(s, shortSeat).some(d => d.rank < c.rank)));
  // One resource predicate governs voluntary follow/discard/capture decisions.
  const reserveStillRequired = gapUnseen || (shortBlockers.length > 0 && !hardReturn);
  const stage: ProgramStage = gapUnseen ? 'establish-gap' : shortBlockers.length ? 'unblock-short' : 'cash-long';
  const emit = (c: Card, kind: string, reason: string): PhaseAction => ({ stage, action: { cardId: c.id, kind, reason } });
  const ordinary = (): PhaseAction => {
    const delegated = ordinaryChoice?.();
    if (delegated?.cardId === null) return { stage, action: null };
    const ordinaryCardId = delegated?.cardId ?? fallbackCardId;
    if (reserve && reserveStillRequired && ordinaryCardId === reservedId) {
      if (loserBudget < 1)
        return { stage, action: null, invalid: 'reserve-preserving-fallback-has-no-global-loss-budget' };
      const alternative = o.legalCards.filter(c => c.id !== reservedId).sort(low)[0];
      if (alternative) return emit(alternative, 'retain-reserved-control', 'ordinary-fallback-must-retain-required-target-return-control');
      return { stage, action: null, invalid: 'reserved-return-control-compelled-before-required-transfer' };
    }
    return { stage, action: null };
  };
  if (gapUnseen && !reserve) return { stage, action: null, invalid: 'reserved-target-control-consumed-before-gap-establishment' };
  const loserBudget = 13 - (o.contract.level + 6) - o.tricksWon[sideOf(f.opponents[0])];
  if (gapUnseen && dangerThreat(o, f, spec) >= loserBudget) return { stage, action: null, invalid: 'public-danger-return-exhausts-remaining-loss-budget' };
  const lead = o.currentTrick[0];
  const targetCurrent = lead?.card.suit === suit;
  const gapInTrick = o.currentTrick.some(p => f.opponents.includes(p.seat) && spec.resources!.gapCardIds!.includes(p.card.id));
  if (targetCurrent && o.actingSeat === longSeat && gapInTrick && reserve && legal.some(c => c.id === reserve.id)) {
    if (!reserveStillRequired)
      return emit(reserve, 'remove-exposed-gap', 'public-gap-played-take-master-with-required-short-control-return-preserved');
    if (loserBudget < 1) return { stage, action: null, invalid: 'exposed-gap-concession-exceeds-global-remaining-loss-budget' };
    const lowFollow = legal.filter(c => c.id !== reservedId).sort(low)[0];
    if (lowFollow) return emit(lowFollow, 'concede-exposed-gap', 'exposed-gap-wins-one-budgeted-round-retain-sole-last-blocker-return-master');
    return { stage, action: null, invalid: 'exposed-gap-compels-sole-return-master-before-short-blockers-clear' };
  }
  if (gapUnseen) {
    const setup = legal.filter(c => spec.resources!.establishmentCardIds!.includes(c.id)).sort(high);
    if (!lead) {
      if (o.actingSeat === shortSeat && setup.length)
        return emit(setup[0], 'pressure-gap', 'pressure-one-intermediate-control-from-short-hand-preserve-long-master');
      const otherSetup = (o.actingSeat === longSeat ? S : tail)
        .filter(c => spec.resources!.establishmentCardIds!.includes(c.id)).sort(high);
      const lowLead = legal.filter(c => c.id !== reservedId && otherSetup.some(d => d.rank > c.rank)).sort(low)[0];
      if (lowLead) return emit(lowLead, 'lead-to-intermediate-control', 'lead-low-to-public-setup-honor-retain-top-return-control');
      if (o.actingSeat === longSeat && setup.length)
        return emit(setup[0], 'pressure-gap', 'pressure-intermediate-honor-in-long-hand-with-top-control-retained');
    } else if (targetCurrent) {
      const winnerRank = Math.max(...o.currentTrick.filter(p => p.card.suit === suit).map(p => p.card.rank));
      const alliedLead = f.team.includes(lead.seat);
      const leadIsSetup = spec.resources!.establishmentCardIds!.includes(lead.card.id);
      if (!alliedLead || !leadIsSetup) {
        const pressure = setup.find(c => c.rank > winnerRank);
        if (pressure) return emit(pressure, 'receive-intermediate-control', 'receive-low-target-lead-with-setup-honor-not-reserved-master');
      }
      const lowFollow = legal.filter(c => c.id !== reservedId).sort(low)[0];
      if (lowFollow) return emit(lowFollow, 'retain-reserved-control', 'gap-unseen-follow-low-preserve-in-suit-return-master');
    }
    return ordinary();
  }
  // The missing control is now public. Clear short winners, then overtake only
  // its last higher blocker; earlier overtakes strand the remaining short controls.
  if (targetCurrent && o.actingSeat === longSeat && lead.seat === shortSeat && reserve) {
    const shortPlay = o.currentTrick.find(p => p.seat === shortSeat)!;
    const remainingBlockers = S.filter(c => f.master(c) && c.rank > tailHigh);
    const lower = legal.filter(c => c.id !== reservedId && c.rank < shortPlay.card.rank).sort(low)[0];
    if (remainingBlockers.length && lower) return emit(lower, 'unblock-short', reserveStillRequired
      ? 'short-controls-remain-follow-low-retain-required-last-blocker-return'
      : 'short-controls-remain-follow-low-before-final-transfer');
    if (!remainingBlockers.length && shortPlay.card.rank > tailHigh && reserve.rank > shortPlay.card.rank &&
        legal.some(c => c.id === reserve.id))
      return emit(reserve, 'overtake-last-short-control', 'last-short-blocker-played-overtake-with-reserved-master-enter-long-tail');
  }
  if (!lead && shortBlockers.length) {
    if (o.actingSeat === shortSeat) return emit([...shortBlockers].sort(high)[0], 'unblock-short', 'cash-short-control-before-last-blocker-transfer');
    const lowLead = legal.filter(c => c.id !== reservedId && shortBlockers.some(d => d.rank > c.rank)).sort(low)[0];
    if (lowLead) return emit(lowLead, 'lead-to-unblock', 'lead-low-to-clear-short-controls-keep-final-overtake');
  }
  if (!lead && o.actingSeat === shortSeat && !shortBlockers.length) {
    const longMasters = L.filter(f.master);
    const lowLead = legal.filter(c => longMasters.some(d => d.rank > c.rank)).sort(low)[0];
    if (lowLead) return emit(lowLead, 'enter-long-tail', 'short-blockers-cleared-lead-low-to-public-long-master');
    for (const s of SUITS.filter(s => s !== suit)) {
      const target = f.topFor(s, longSeat).filter(f.master).sort(low)[0];
      const entryLead = target && o.legalCards.filter(c => c.suit === s && c.rank < target.rank).sort(low)[0];
      if (entryLead) return emit(entryLead, 'external-entry-to-long-tail', 'short-target-suit-exhausted-use-hard-public-master-entry');
    }
  }
  if (lead?.seat === shortSeat && o.actingSeat === longSeat && !gapUnseen) {
    const winnerRank = Math.max(...o.currentTrick.filter(p => p.card.suit === lead.card.suit).map(p => p.card.rank));
    if (lead.card.suit !== suit || !shortBlockers.length) {
      const receive = o.legalCards.filter(c => c.suit === lead.card.suit && f.master(c) && c.rank > winnerRank).sort(low)[0];
      if (receive) return emit(receive, 'receive-long-tail-entry', 'receive-public-master-entry-after-target-gap-established');
    }
  }
  const cash = activeTargetCash(o, f, spec);
  if (cash) return { stage: 'cash-long', action: cash };
  if (!lead && o.actingSeat === longSeat)
    return { stage, action: null, invalid: 'post-gap-phase-has-no-supported-public-target-cash-or-unblock-action' };
  // If the reserve was spent as intended and we are not currently in the long
  // hand, an external hard transfer is required; no imagined return is invented.
  if (!lead && o.actingSeat === shortSeat && L.length &&
      !SUITS.some(s => s !== suit && f.topFor(s, longSeat).some(c => f.master(c) && f.topFor(s, shortSeat).some(d => d.rank < c.rank))))
    return { stage, action: null, invalid: 'long-tail-unreachable-without-current-public-transfer' };
  return ordinary();
}
