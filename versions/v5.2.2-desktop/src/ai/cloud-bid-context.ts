import { auctionStatus, finalContract, legalCalls, sameCall } from '../core/auction';
import { scoreContract } from '../core/scoring';
import { isVulnerable, nextSeat, partnerOf, PASS, sideOf, SUITS, type AuctionEntry, type Suit } from '../core/types';
import { describeCall } from './bidding';
import { isNaturalNoTrumpAt, publicCallMeaningAt, publicKeycardTrumpAt, type PublicCallMeaning } from './bidding-semantics';
import type { BiddingObservation } from './observation';
import { standardAceContext, standardReplyActor } from './standard-aces';
import type { BiddingSystem } from './systems';

export const CLOUD_BID_GUIDANCE = [
  'bidFacts的hcp和suitLengths按当前实牌计算。publicPromises记录公开约定的点力、套长、支持及止张范围。估计搭档和对手时保留范围，遇到自相矛盾的承诺以可核对的牌和叫序为依据。',
  '结合本手套质、配合、止张和已公开的逼叫义务，比较止叫、邀局和直接进局。竞争加叫或牺牲还要估计两边的成约机会、宕墩和局况比分。',
  'standingContract按余下各家Pass推导。先用公开叫品意义区分惩罚加倍、技术性加倍和人工应叫。考虑惩罚加倍时，用passVsDoubleScore比较同一定约下本方的原始得分，按defensiveTricksToSet核对击宕所需墩数。区分可兑现赢墩、需进手或需保护的墩、可合理推断的搭档赢墩。估计赢墩证据偏弱时，优先考虑Pass或合适的自然竞争叫。',
  'fitConflicts列出本手张数加同伴承诺超过13张的花色。该长度承诺失效，不能换成一个仍偏乐观的配合估计。五阶及以上的自由再竞争先核对可信配合、预期进攻输墩和competingSuitScores，再比较让对手打。partnerMayActAfterPass为真时，你现在Pass并不会替同伴放弃其下一次加倍或叫牌机会。若配合承诺已矛盾且无法用其他事实支持预期进攻墩数，优先Pass保留同伴的选择。'
];

export function cloudBidFacts({ auction, hand, seat, vulnerability }: BiddingObservation,
  partnerSuitMinimums: Partial<Record<Suit, number>> = {}) {
  const partner = partnerOf(seat);
  const ourVulnerable = isVulnerable(vulnerability, seat);
  const theirVulnerable = isVulnerable(vulnerability, nextSeat(seat));
  const suitLengths = { C: 0, D: 0, H: 0, S: 0 };
  let hcp = 0;
  for (const card of hand) {
    suitLengths[card.suit]++;
    hcp += Math.max(0, card.rank - 10);
  }
  const fitConflicts = SUITS.flatMap(suit => {
    const claimed = partnerSuitMinimums[suit] ?? 0;
    const physicallyPossible = 13 - suitLengths[suit];
    return claimed > physicallyPossible ? [{ suit, ownLength: suitLengths[suit], claimedPartnerMinimum: claimed, physicallyPossible }] : [];
  });
  const handFacts = { hcp, suitLengths, partner, ourVulnerable, theirVulnerable,
    ...(fitConflicts.length && { fitConflicts }), standingContract: undefined, passVsDoubleScore: undefined };

  const { lastBid, passes } = auctionStatus(auction);
  if (lastBid?.call.kind !== 'bid') return handFacts;
  const passesToClose: AuctionEntry[] = [];
  let nextToPass = seat;
  for (let i = passes; i < 3; i++) {
    passesToClose.push({ seat: nextToPass, call: PASS });
    nextToPass = nextSeat(nextToPass);
  }

  const { level, strain, doubled, declarer, leader } = finalContract([...auction, ...passesToClose])!;
  const opponentsDeclare = sideOf(lastBid.seat) !== sideOf(seat);
  const standingContract = { level, strain, doubled, lastBidder: lastBid.seat, opponentsDeclare, declarer, leader,
    passDoesNotCloseNow: passesToClose.length > 1,
    partnerMayActAfterPass: passesToClose.slice(1).some(entry => entry.seat === partner),
    defensiveTricksToSet: 8 - level };
  if (!opponentsDeclare || doubled !== 0 || passes >= 3) return { ...handFacts, standingContract };

  const competingSuitScores = level >= 4 ? SUITS.flatMap(suit => {
    if ((partnerSuitMinimums[suit] ?? 0) < 4) return [];
    const offer = legalCalls(auction, seat).find(call => call.kind === 'bid' && call.strain === suit);
    if (offer?.kind !== 'bid' || offer.level < 5) return [];
    const contract = { level: offer.level, strain: offer.strain, doubled: 0 as const };
    const target = offer.level + 6;
    return [{ id: `${offer.level}${suit}`, madeExactly: scoreContract(contract, target, ourVulnerable).total,
      downOneIfDoubled: scoreContract({ ...contract, doubled: 1 }, target - 1, ourVulnerable).total,
      downTwoIfDoubled: scoreContract({ ...contract, doubled: 1 }, target - 2, ourVulnerable).total }];
  }) : [];
  // Conditional raw scores from the caller's side, assuming the strain and level stay the same.
  const scorePair = (tricks: number) => ({
    pass: -scoreContract({ level, strain, doubled: 0 }, tricks, theirVulnerable).total,
    double: -scoreContract({ level, strain, doubled: 1 }, tricks, theirVulnerable).total
  });
  const contractTricks = level + 6;
  return { ...handFacts, standingContract, ...(competingSuitScores.length && { competingSuitScores }), passVsDoubleScore: {
    madeExactly: scorePair(contractTricks), downOne: scorePair(contractTricks - 1), downTwo: scorePair(contractTricks - 2)
  } };
}

/** Correct the cloud label when high natural penalty classification intercepts a SAYC DOPI reply. */
export function cloudBidPublicMeaningAt(auction: AuctionEntry[], index: number, system: BiddingSystem): PublicCallMeaning {
  const meaning = publicCallMeaningAt(auction, index, system);
  const { call, seat } = auction[index];
  if (system !== 'sayc' || call.kind !== 'double' || meaning.artificial) return meaning;

  const standard = standardAceContext(auction.slice(0, index), system, publicKeycardTrumpAt, isNaturalNoTrumpAt);
  if (standard?.interference !== 'DOPI' || !standardReplyActor(standard, seat)) return meaning;
  const reply = standard.replies.find(candidate => sameCall(candidate.call, call));
  if (!reply) return meaning;

  const kings = standard.phase === 'king-ask';
  return { index, seat, role: kings ? 'king-answer' : 'keycard-answer', roleLabel: 'SAYC标准问叫回答',
    defined: true, artificial: true, suitMinimums: {}, stopperSources: [], forcing: 'none', intent: 'answer',
    invitation: false, agreedTrump: standard.trump, description: `DOPI回答：${reply.counts.join('或')}张${kings ? 'K' : 'A'}` };
}

export function cloudBidPublicDescriptionAt(auction: AuctionEntry[], index: number, system: BiddingSystem): string | undefined {
  const entry = auction[index];
  if (!entry) return undefined;
  const prefix = auction.slice(0, index);
  return cloudBidPublicMeaningAt([...prefix, entry], index, system).description
    ?? describeCall(prefix, entry.seat, entry.call, system);
}
