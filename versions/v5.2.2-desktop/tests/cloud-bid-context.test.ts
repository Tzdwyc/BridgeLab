import { describe, expect, it } from 'vitest';
import { legalCalls } from '../src/core/auction';
import { SEATS, type Seat, type Suit, type Vulnerability } from '../src/core/types';
import { publicCallMeaningAt } from '../src/ai/bidding-semantics';
import { cloudBidFacts, cloudBidPublicMeaningAt } from '../src/ai/cloud-bid-context';
import type { BiddingObservation } from '../src/ai/observation';
import { parseAuction } from './fixtures/android-stack-incident';

const board16Hand = 'KQ9.AJ72.8.AKJ63';
const sacrificePassHand = '74.QT965.9762.92';

function observation(prefix: string, holding: string, dealer: Seat = 'N', vulnerability: Vulnerability = 'None'): BiddingObservation {
  const auction = parseAuction(prefix, dealer);
  const seat = SEATS[(SEATS.indexOf(dealer) + auction.length) % 4];
  const suits: Suit[] = ['S', 'H', 'D', 'C'];
  const hand = holding.split('.').flatMap((text, index) => [...text.replace('-', '')].map(symbol => {
    const suit = suits[index];
    const rank = '23456789TJQKA'.indexOf(symbol) + 2;
    return { suit, rank, id: `${suit}${rank}` };
  }));
  return { phase: 'auction', board: 1, vulnerability, auction, hand, seat, actingSeat: seat, legalCalls: legalCalls(auction, seat) };
}

describe('cloud bidding facts', () => {
  it('uses actual cards and conditional scores in the historical 5H position', () => {
    const obs = observation('P P 4S 5H P P', board16Hand, 'W', 'EW');
    expect(cloudBidFacts(obs)).toEqual({
      hcp: 18, suitLengths: { C: 5, D: 1, H: 4, S: 3 }, partner: 'W', ourVulnerable: true, theirVulnerable: false,
      standingContract: { level: 5, strain: 'H', doubled: 0, lastBidder: 'S', opponentsDeclare: true, declarer: 'S', leader: 'W',
        passDoesNotCloseNow: false, partnerMayActAfterPass: false, defensiveTricksToSet: 3 },
      passVsDoubleScore: { madeExactly: { pass: -450, double: -650 }, downOne: { pass: 50, double: 100 },
        downTwo: { pass: 100, double: 300 } }
    });
  });

  it('distinguishes passing to partner from closing, and prices high suit competition conditionally', () => {
    const west = observation('P P 4S 5H', 'AJT852.4.543.T84', 'W', 'EW');
    expect(cloudBidFacts(west, { S: 8 })).toMatchObject({
      fitConflicts: [{ suit: 'S', ownLength: 6, claimedPartnerMinimum: 8, physicallyPossible: 7 }],
      standingContract: { passDoesNotCloseNow: true, partnerMayActAfterPass: true },
      competingSuitScores: [{ id: '5S', madeExactly: 650, downOneIfDoubled: -200, downTwoIfDoubled: -500 }],
    });
    const east = observation('P P 4S 5H P P', board16Hand, 'W', 'EW');
    expect(cloudBidFacts(east)).toMatchObject({ standingContract: { passDoesNotCloseNow: false, partnerMayActAfterPass: false } });
  });

  it('keeps identical conditional 7NT scores for strong and weak hands', () => {
    const strong = cloudBidFacts(observation('7NT', board16Hand, 'N', 'NS'));
    const weak = cloudBidFacts(observation('7NT', sacrificePassHand, 'N', 'NS'));
    expect(weak).toMatchObject({ hcp: 2, suitLengths: { C: 2, D: 4, H: 5, S: 2 },
      standingContract: { level: 7, strain: 'NT', doubled: 0, declarer: 'N', leader: 'E', defensiveTricksToSet: 1 },
      passVsDoubleScore: { madeExactly: { pass: -2220, double: -2490 }, downOne: { pass: 100, double: 200 },
        downTwo: { pass: 200, double: 500 } }
    });
    expect(strong.passVsDoubleScore).toEqual(weak.passVsDoubleScore);
  });

  it('counts voids before the first bid and uses the first strain bidder for declarer', () => {
    expect(cloudBidFacts(observation('P P', 'AKQJT98.-.543.876'))).toEqual({
      hcp: 10, suitLengths: { C: 3, D: 3, H: 0, S: 7 }, partner: 'N', ourVulnerable: false, theirVulnerable: false
    });
    const ourBid = cloudBidFacts(observation('1H P 3H P', board16Hand));
    expect(ourBid.standingContract).toMatchObject({ lastBidder: 'S', opponentsDeclare: false, declarer: 'N', leader: 'E' });
    expect(ourBid.passVsDoubleScore).toBeUndefined();
    const redoubled = cloudBidFacts(observation('1H X XX P P', sacrificePassHand));
    expect(redoubled.standingContract).toMatchObject({ doubled: 2, opponentsDeclare: true, defensiveTricksToSet: 7 });
    expect(redoubled.passVsDoubleScore).toBeUndefined();
  });
});

describe('cloud public meaning for interrupted SAYC asks', () => {
  it('gives DOPI priority in the outbound meaning without changing the historical classifier', () => {
    const auction = parseAuction('1H P 2NT P 4NT 5D X');
    const index = auction.length - 1;
    expect(publicCallMeaningAt(auction, index, 'sayc')).toMatchObject({ role: 'double', artificial: false });
    expect(cloudBidPublicMeaningAt(auction, index, 'sayc')).toMatchObject({
      role: 'keycard-answer', artificial: true, defined: true, intent: 'answer', suitMinimums: {},
      agreedTrump: 'H', description: 'DOPI回答：0张A'
    });
    expect(cloudBidPublicMeaningAt([...auction, ...parseAuction('P', 'W')], index, 'sayc')).toEqual(
      cloudBidPublicMeaningAt(auction, index, 'sayc'));
  });

  it.each([
    ['1NT P 4C 4S X', 'keycard-answer', 'DOPI回答：0张A'],
    ['1H P 2NT P 4NT 5D P', 'keycard-answer', 'DOPI回答：1张A'],
    ['1H P 2NT P 4NT 5D 5H', 'keycard-answer', 'DOPI回答：2张A'],
    ['1H P 2NT P 4NT X XX', 'keycard-answer', 'ROPI回答：0张A'],
    ['1H P 2NT P 4NT X P', 'keycard-answer', 'ROPI回答：1张A'],
    ['1H P 2NT P 4NT P 5C P 5NT 6D X', 'king-answer', 'DOPI回答：0张K']
  ])('preserves the standard reply for %s', (prefix, role, description) => {
    const auction = parseAuction(prefix);
    expect(cloudBidPublicMeaningAt(auction, auction.length - 1, 'sayc')).toMatchObject({ role, artificial: true, description });
  });

  it('leaves ordinary high penalty and other system meanings to their existing classifier', () => {
    const highPenalty = parseAuction('7NT X');
    expect(cloudBidPublicMeaningAt(highPenalty, 1, 'sayc')).toEqual(publicCallMeaningAt(highPenalty, 1, 'sayc'));
    const interruptedAsk = parseAuction('1H P 2NT P 4NT 5D X');
    for (const system of ['two-over-one', 'precision'] as const) {
      expect(cloudBidPublicMeaningAt(interruptedAsk, 6, system)).toEqual(publicCallMeaningAt(interruptedAsk, 6, system));
    }
  });
});
