import { describe, expect, it } from 'vitest';
import { buildCompactCloudBid } from '../src/ai/cloud-bid-request';
import { cloudBidFacts, cloudBidPublicMeaningAt } from '../src/ai/cloud-bid-context';
import type { BiddingObservation } from '../src/ai/observation';
import { legalCalls } from '../src/core/auction';
import { nextSeat, type Seat, type Suit } from '../src/core/types';
import { parseAuction } from './fixtures/android-stack-incident';

function biddingPosition(prefix: string, holding: string, dealer: Seat = 'N') {
  const auction = parseAuction(prefix, dealer);
  const seat = auction.length ? nextSeat(auction.at(-1)!.seat) : dealer;
  const suits: Suit[] = ['S', 'H', 'D', 'C'];
  const hand = holding.split('.').flatMap((ranks, index) => [...ranks].map(symbol => {
    const rank = '23456789TJQKA'.indexOf(symbol) + 2;
    return { suit: suits[index], rank, id: `${suits[index]}${rank}` };
  }));
  const obs: BiddingObservation = { phase: 'auction', board: 1, seat, actingSeat: seat, auction, hand,
    vulnerability: 'EW', legalCalls: legalCalls(auction, seat) };
  const candidates = obs.legalCalls.map(call => ({
    id: call.kind === 'bid' ? `${call.level}${call.strain}` : call.kind,
    call,
    meaning: cloudBidPublicMeaningAt([...auction, { seat, call }], auction.length, 'sayc')
  }));
  return { obs, candidates };
}

describe('compact cloud bidding request', () => {
  it('keeps all DOPI choices in order and marks exact counts separately from reply restrictions', () => {
    const { obs, candidates } = biddingPosition('1H P 2NT P 4NT 5D', 'KQT9.QJ72.876.63');
    const request = buildCompactCloudBid(candidates, cloudBidFacts(obs), ['double']);

    expect(request.legalCalls).toEqual(candidates.map(({ id }) => ({ id })));
    expect(Object.keys(request.priority)[0]).toBe('requiredReplies');
    expect(request.priority).toMatchObject({ requiredReplies: ['double'] });
    expect(request.callNotes.double).toMatchObject({
      role: 'keycard-answer', artificial: true, description: 'DOPI回答：0张A'
    });
    expect(request.callNotes.pass).toMatchObject({
      role: 'keycard-answer', artificial: true, description: 'DOPI回答：1张A'
    });
    expect(request.callNotes['7S']).toBeUndefined();
  });

  it('keeps a Natural suit quality requirement while omitting the ordinary Pass note', () => {
    const { obs, candidates } = biddingPosition('', 'QJT9876.52.875.3');
    const request = buildCompactCloudBid(candidates, cloudBidFacts(obs));

    expect(request.callNotes.pass).toBeUndefined();
    expect(request.callNotes['3S']).toMatchObject({
      role: 'natural-opening', hcpRange: { min: 5, max: 10 },
      description: expect.stringContaining('本套至少一张Q以上大牌')
    });
  });

  it('uses public fit conflicts, the Pass turn, and applicable score comparisons for priority', () => {
    const { obs, candidates } = biddingPosition('P P 4S 5H', 'AJT852.4.543.T84', 'W');
    const request = buildCompactCloudBid(candidates, cloudBidFacts(obs, { S: 8 }));

    expect(request.priority).toMatchObject({
      fitConflicts: { suits: ['S'] },
      partnerMayActAfterPass: true,
      standingContract: { level: 5, strain: 'H', passDoesNotCloseNow: true, defensiveTricksToSet: 3,
        penaltyScoreCheck: expect.stringContaining('bidFacts.passVsDoubleScore'),
        competingSuitScoreCheck: expect.stringContaining('bidFacts.competingSuitScores') }
    });
    expect(request.callNotes.double).toMatchObject({ role: 'double', roleLabel: 'penalty' });
  });
});
