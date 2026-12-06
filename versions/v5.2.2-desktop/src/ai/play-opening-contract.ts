import { publicCallMeaningAt } from './bidding-semantics';
import type { PlayObservation } from './observation';
import type { OpeningContractDiagnostics } from './play-advisor-types';
import type { BiddingSystem } from './systems';
import type { Seat } from '../core/types';

export interface OpeningHcpRange { seat: Seat; min: number; max: number }
export interface OpeningContract {
  range: OpeningHcpRange | null;
  diagnostics: OpeningContractDiagnostics;
}

/** The existing first-opening scope only. These are compatibility windows,
 * not new bidding agreements or constraints inferred from later calls. */
function legacyRange(obs: PlayObservation, index: number, system: BiddingSystem): OpeningHcpRange | null {
  const entry = obs.auction[index];
  if (entry.call.kind !== 'bid') return null;
  const { level, strain } = entry.call;
  const range = (min: number, max: number) => ({ seat: entry.seat, min, max });
  if (system === 'precision') {
    if (level === 1 && strain === 'C') return range(16, 40);
    if (level === 1 && strain === 'NT') return range(13, 15);
    if (level === 2 && strain === 'NT') return range(22, 23);
    if (level === 1 || level === 2 && (strain === 'C' || strain === 'D')) return range(11, 15);
    if (level === 2 && (strain === 'H' || strain === 'S')) return range(6, 10);
    return null;
  }
  if (level === 1 && strain === 'NT') return range(15, 17);
  if (level === 2 && strain === 'NT') return range(20, 21);
  if (level === 2 && strain === 'C') return range(22, 40);
  if (level === 2) return range(6, 10);
  if (level === 1) return range(11, 22);
  return null;
}

/** Resolve one public opening at its own prefix. Keep learned opening styles
 * and archived agreements conservative; only the agreed weak-two discrepancy
 * changes a numeric filter. No actual hidden hand enters this boundary. */
export function resolveOpeningContract(obs: PlayObservation, system: BiddingSystem): OpeningContract {
  const index = obs.auction.findIndex(entry => entry.call.kind === 'bid');
  const diagnostics: OpeningContractDiagnostics = {
    version: 'first-opening-v1', source: 'legacy-unconstrained', openingIndex: index < 0 ? null : index,
    reason: index < 0 ? 'no-opening' : 'unsupported-opening'
  };
  if (index < 0 || obs.auction.slice(0, index).some(entry => entry.call.kind !== 'pass')) return { range: null, diagnostics };
  const legacy = legacyRange(obs, index, system);
  if (!legacy) return { range: null, diagnostics };
  diagnostics.seat = legacy.seat;
  diagnostics.range = { min: legacy.min, max: legacy.max };
  if (system === 'natural-lite') {
    diagnostics.source = 'legacy-archive'; diagnostics.reason = 'archived-agreement';
    return { range: legacy, diagnostics };
  }
  let meaning: ReturnType<typeof publicCallMeaningAt>;
  try { meaning = publicCallMeaningAt(obs.auction.slice(0, index + 1), index, system); }
  catch {
    diagnostics.source = 'physical-fallback'; diagnostics.reason = 'public-meaning-unavailable';
    delete diagnostics.range;
    return { range: null, diagnostics };
  }
  const range = meaning.hcpRange;
  if (!meaning.defined || !range || !Number.isInteger(range.min) || !Number.isInteger(range.max)
    || range.min < 0 || range.max > 40 || range.min > range.max) {
    diagnostics.source = 'physical-fallback'; diagnostics.reason = !meaning.defined || !range
      ? 'public-meaning-unavailable' : 'invalid-public-range';
    delete diagnostics.range;
    return { range: null, diagnostics };
  }
  diagnostics.publicRange = { min: range.min, max: range.max };
  const call = obs.auction[index].call;
  if (system !== 'precision' && call.kind === 'bid' && call.level === 1 && call.strain !== 'NT') {
    diagnostics.source = 'legacy-deferred'; diagnostics.reason = 'one-suit-style-deferred';
    return { range: legacy, diagnostics };
  }
  const agreedWeakTwo = (system === 'sayc' || system === 'two-over-one') && call.kind === 'bid'
    && call.level === 2 && ['D', 'H', 'S'].includes(call.strain) && range.min === 5 && range.max === 11;
  if (agreedWeakTwo || range.min === legacy.min && range.max === legacy.max) {
    diagnostics.source = 'public-meaning'; diagnostics.reason = 'public-opening';
    diagnostics.range = { min: range.min, max: range.max };
    return { range: { seat: legacy.seat, min: range.min, max: range.max }, diagnostics };
  }
  diagnostics.source = 'legacy-deferred'; diagnostics.reason = 'public-range-disagreement';
  return { range: legacy, diagnostics };
}
