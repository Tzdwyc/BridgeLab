import { suggestSystemBid } from './bid-strategy';
import type { BiddingObservation } from './observation';
import type { BiddingSystem } from './systems';

/** The host uses the same validated profile and dispatcher as the local table. */
export function chooseLanBid(obs: BiddingObservation, system: BiddingSystem = 'two-over-one') {
  return suggestSystemBid(obs, { system, allowLookahead: false });
}
