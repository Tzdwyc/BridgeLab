import { bidValue, legalCalls, sameCall } from '../core/auction';
import { sortCards } from '../core/deal';
import { legalCards } from '../core/play';
import { SEATS, sideOf, type Call, type Card, type PlayedCard } from '../core/types';
import { agreementVersionFor } from './bid-strategy';
import { enforceBiddingConsistency } from './bidding-consistency';
import { analyzeAuctionSemantics, publicCallMeaningAt, publicPendingResponse, publicPenaltyConversionBefore } from './bidding-semantics';
import { cloudDecide, CloudError, type CloudMessage, type CloudUsage } from './cloud-client';
import { assessCandidates } from './constrained-sl';
import { evaluateHighContractPenalty } from './high-contract-penalty';
import type { BiddingObservation, Observation, PlayObservation } from './observation';
import type { PlayCandidateEvaluation, PlayDecision } from './play-advisor-types';
import { SYSTEMS, type BiddingSystem } from './systems';

export interface CloudStrategyOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  purpose: 'robot' | 'hint';
  agreementVersion?: string;
  onRequest?: () => boolean;
}

export interface CloudSelection<T> { candidate: T; reason: string; usage?: CloudUsage }
interface Candidate<T> { id: string; value: T; evidence: object }

const MAX_CANDIDATES = 4;
const BID_ROLES = new Set([
  'pass', 'natural-overcall', 'natural-response', 'natural-nt', 'natural-preference',
  'natural-nt-minor-correction', 'natural-second-suit', 'natural-repeat', 'natural-support',
  'competitive-support', 'long-minor-invitation', 'accepted-invitation', 'passed-second-suit',
  'takeout-support-invitation', 'takeout-minor-invitation', 'semi-nt-new-major-invitation',
  'semi-nt-new-minor-invitation', 'preempt-natural-nt', 'nt-competitive-major-game'
]);

const callId = (call: Call): string => call.kind === 'bid' ? `${call.level}${call.strain}` : call.kind;
const cardIds = (cards: Card[]): string[] => sortCards(cards).map(card => card.id);
const plays = (history: PlayedCard[]) => history.map(({ seat, card }) => [seat, card.id]);
const gameLevel = (strain: string) => strain === 'NT' ? 3 : strain === 'H' || strain === 'S' ? 4 : 5;

export function shortlistCloudBid(obs: BiddingObservation, system: BiddingSystem, baseline: Call): Candidate<Call>[] {
  if (obs.seat !== obs.actingSeat || obs.legalCalls.length < 2 || !obs.auction.some(entry => entry.call.kind === 'bid')) return [];
  const semantics = analyzeAuctionSemantics(obs.auction, obs.seat, system);
  if (semantics.mustBid || semantics.forcing !== 'none' || semantics.currentContractArtificial
      || publicPendingResponse(obs.auction, obs.seat, system)
      || publicPenaltyConversionBefore(obs.auction, obs.seat, system)
      || evaluateHighContractPenalty(obs, system)) return [];
  const eligible = assessCandidates(obs, system).filter(({ call, allowed, meaning }) =>
    allowed && meaning.defined && !meaning.artificial && BID_ROLES.has(meaning.role)
    && (call.kind === 'pass' || call.kind === 'bid' && call.level <= gameLevel(call.strain))
    && !enforceBiddingConsistency(obs, call, system));
  const anchor = eligible.find(item => sameCall(item.call, baseline));
  if (!anchor) return [];
  const baselineOrder = bidValue(baseline);
  const alternatives = eligible.filter(item => item !== anchor).sort((a, b) => {
    const priority = (call: Call) => call.kind === 'pass' ? 0
      : 1 + (baseline.kind === 'bid' ? Math.abs(bidValue(call) - baselineOrder) : bidValue(call));
    return priority(a.call) - priority(b.call);
  });
  const groups = new Set<string>();
  return [anchor, ...alternatives].filter(({ call, meaning }) => {
    const key = call.kind === 'bid' ? `${call.strain}/${meaning.intent}/${call.level >= gameLevel(call.strain)}` : call.kind;
    if (groups.has(key)) return false;
    groups.add(key);
    return true;
  }).slice(0, MAX_CANDIDATES).map(({ call, meaning }) => ({
    id: callId(call), value: call, evidence: {
      role: meaning.role, intent: meaning.intent, hcpRange: meaning.hcpRange,
      suitMinimums: meaning.suitMinimums, ...(meaning.description && { meaning: meaning.description.slice(0, 320) })
    }
  }));
}

function visibleActingHand(obs: PlayObservation): Card[] | null {
  if (obs.seat === obs.actingSeat) return obs.hand;
  return obs.seat === obs.contract.declarer && obs.actingSeat === obs.contract.dummy
    && obs.dummy?.seat === obs.actingSeat ? obs.dummy.cards : null;
}

function metricCandidate(candidate: PlayCandidateEvaluation) {
  const rounded = (value: number) => Math.round(value * 1000) / 1000;
  return { support: candidate.support, makeRate: rounded(candidate.makeRate),
    expectedDeclarerTricks: rounded(candidate.expectedDeclarerTricks),
    worstDeclarerTricks: candidate.worstDeclarerTricks, bestDeclarerTricks: candidate.bestDeclarerTricks };
}

export function shortlistCloudPlay(obs: PlayObservation, baseline: string, decision: PlayDecision | null): Candidate<string>[] {
  const hand = visibleActingHand(obs);
  const effective = decision?.diagnostics?.effectiveSampleCount ?? decision?.sampleCount ?? 0;
  if (!hand || !decision || decision.engine !== 'sampled-dds' || decision.fallback
      || decision.cardId !== baseline || effective < 4 || decision.sampleCount < 4) return [];
  const legal = legalCards(hand, obs.currentTrick).filter(card => obs.legalCards.some(item => item.id === card.id));
  const cards = new Map(legal.map(card => [card.id, card]));
  const strong = decision.sampleCount >= 8 && effective >= 6;
  const supported = decision.candidates.filter(item => cards.has(item.cardId)
    && item.support === decision.sampleCount && Number.isFinite(item.expectedDeclarerTricks) && Number.isFinite(item.makeRate));
  const anchor = supported.find(item => item.cardId === baseline);
  if (!anchor) return [];
  const declaring = sideOf(obs.actingSeat) === sideOf(obs.contract.declarer);
  const utility = (item: PlayCandidateEvaluation) => declaring ? item.makeRate : 1 - item.makeRate;
  const tricks = (item: PlayCandidateEvaluation) => declaring ? item.expectedDeclarerTricks : -item.expectedDeclarerTricks;
  const downside = (item: PlayCandidateEvaluation) => declaring ? item.worstDeclarerTricks : -item.bestDeclarerTricks;
  const ordered = supported.filter(item => item !== anchor
    && utility(item) >= utility(anchor) - (strong ? 0.125 : 0) - 1e-9
    && tricks(item) >= tricks(anchor) - (strong ? 0.5 : 0.25) - 1e-9
    && downside(item) >= downside(anchor) - (strong ? 1 : 0))
    .sort((a, b) => utility(b) - utility(a) || tricks(b) - tricks(a) || downside(b) - downside(a));
  const groups = new Set<string>();
  const cardGroup = (card: Card) => `${card.suit}/${card.rank >= 11 ? 'honor' : 'spot'}`;
  const candidates = [anchor, ...ordered].filter(item => {
    const group = cardGroup(cards.get(item.cardId)!);
    if (groups.has(group)) return false;
    groups.add(group);
    return true;
  });
  return candidates.slice(0, strong ? MAX_CANDIDATES : 2).map(item => ({
    id: item.cardId, value: item.cardId, evidence: { coverage: strong ? 'strong' : 'weak', ...metricCandidate(item) }
  }));
}

export function cloudSystemPrompt(phase: Observation['phase'], system: BiddingSystem, agreementVersion = agreementVersionFor(system)): string {
  const criteria = phase === 'auction' ? [
    'Start from the public auction. Distinguish natural promises, descriptive or limiting bids, invitational bids, and artificial or forcing agreements. The candidate-specific meaning and ranges govern this exact sequence; do not import a different convention or require a response to a nonforcing signoff.',
    'Infer partner’s range and fit only from public promises. Revalue honors, suit texture, shortness, and working controls only when the inferred fit justifies it. Check whether a no-trump candidate has the required stoppers, entries, and a source of tricks. Use the hand’s actual strength instead of assuming every distributional point is usable.',
    'Compare the likely result of stopping, accepting an invitation, choosing a different strain, or competing. In contested auctions consider the vulnerability of both sides, whether our bid is likely to make, the consequence of a double, and whether letting opponents play is more favorable. An extra level needs a credible scoring reason. Contextual public descriptions may narrow what a bid promises.'
  ] : [
    'For declarer, compare routes to the contract before pursuing overtricks. Count established winners and likely losers, plan how to develop a suit, and track entries to each hand. Check whether cashing an honor strands another winner, whether drawing trumps now prevents a necessary ruff, and whether delaying trumps exposes an avoidable ruff. Preserve communications when a long suit or dummy’s entries will be needed later.',
    'For defense, plan how to beat the contract. Compare immediately cashing winners, establishing the setting trick, returning partner’s suit, and switching to attack a visible entry. Consider whether declarer can discard losers, whether an honor must be unblocked, and whether your lead gives up a tenace or hands declarer an entry. Use the stated carding agreement only where the public play supplies a signal opportunity.',
    'The sampled scores measure declarer’s tricks and makeRate in both roles. For defense lower values are generally better. Check coverage and downside as well as the mean. Small sampled differences are uncertain, especially with weak coverage. Distinguish a provable inference from a plausible layout. Infer voids from public failures to follow suit and never assume hidden cards.'
  ];
  return [
    `BridgeLab decision prompt v2 | ${phase} | ${system} | ${agreementVersion}`,
    `Public partnership agreement: ${SYSTEMS[system].summary}.`,
    'Read only the acting perspective supplied in this request. Card IDs use suit C/D/H/S followed by rank 2–14. NT means no trump.',
    ...criteria,
    'Choose exactly one listed candidate ID. If the list has one candidate, the local engine has fixed that choice and only needs its rationale. If no candidate can be recommended, return null as candidate. The baseline is locally safe.',
    'Return only one JSON object with exactly two fields: {"candidate":"listed-id","reason":"简短中文解释"} or {"candidate":null,"reason":"简短中文解释"}. Explain using visible evidence only, in 1–200 characters. Do not use Markdown.'
  ].join('\n');
}

export function cloudDecisionMessages(obs: Observation, system: BiddingSystem, shortlist: readonly Candidate<Call | string>[],
  agreementVersion?: string): CloudMessage[] {
  // The public auction and play precede current-seat information so successive
  // requests can reuse their shared prefix. Every request is self-contained.
  const common = { vulnerability: obs.vulnerability,
    auction: obs.auction.map(({ seat, call }, index) => [seat, callId(call),
      publicCallMeaningAt(obs.auction, index, system).role]) };
  const visiblePlay = obs.phase === 'play' ? {
    contract: { level: obs.contract.level, strain: obs.contract.strain, doubled: obs.contract.doubled,
      declarer: obs.contract.declarer, dummy: obs.contract.dummy },
    completedTricks: obs.completedTricks.map(trick => ({ plays: plays(trick.plays), winner: trick.winner })),
    currentTrick: plays(obs.currentTrick),
    tricksWon: { NS: obs.tricksWon.NS, EW: obs.tricksWon.EW },
    ...(obs.carding && { carding: { agreement: obs.carding.agreement,
      robotSeats: SEATS.filter(seat => obs.carding?.robotSeats.includes(seat)), fromPlayPly: obs.carding.fromPlayPly } })
  } : {};
  const perspective = { seat: obs.seat, actingSeat: obs.actingSeat, hand: cardIds(obs.hand),
    ...(obs.phase === 'play' && {
      dummy: obs.dummy?.seat === obs.contract.dummy ? { seat: obs.dummy.seat, cards: cardIds(obs.dummy.cards) } : null
    })
  };
  return [{ role: 'system', content: cloudSystemPrompt(obs.phase, system, agreementVersion) },
    { role: 'user', content: JSON.stringify({ ...common, ...visiblePlay, ...perspective, baseline: shortlist[0]?.id,
      candidates: shortlist.map(({ id, evidence }) => ({ id, ...evidence })) }) }];
}

export function parseCloudSelection<T>(content: string, shortlist: readonly Candidate<T>[]): CloudSelection<T> | null {
  let value: unknown;
  try {
    if (content.length > 1500) throw new Error();
    value = JSON.parse(content);
  } catch {
    throw new CloudError('invalid_response');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.keys(value).length !== 2
      || !('candidate' in value) || !('reason' in value) || typeof value.reason !== 'string'
      || value.reason.length > 200 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value.reason)
      || !value.reason.trim()) throw new CloudError('invalid_response');
  if (value.candidate === null) return null;
  const found = shortlist.find(item => item.id === value.candidate);
  if (!found) throw new CloudError('invalid_response');
  return { candidate: found.value, reason: value.reason.trim() };
}

async function decide<T extends Call | string>(obs: Observation, system: BiddingSystem,
  shortlist: Candidate<T>[], options: CloudStrategyOptions): Promise<CloudSelection<T> | null> {
  if (shortlist.length < (options.purpose === 'hint' ? 1 : 2)) return null;
  if (options.signal?.aborted) throw new CloudError('cancelled');
  if (options.onRequest?.() === false) return null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, options.timeoutMs ?? 5000);
  try {
    const answer = await cloudDecide(cloudDecisionMessages(obs, system, shortlist, options.agreementVersion), controller.signal);
    const selected = parseCloudSelection(answer.content, shortlist);
    return selected && { ...selected, ...(answer.usage && { usage: answer.usage }) };
  } catch (error) {
    if (controller.signal.aborted) throw new CloudError(options.signal?.aborted ? 'cancelled' : 'timeout');
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}

export function decideCloudBid(obs: BiddingObservation, system: BiddingSystem, baseline: Call, options: CloudStrategyOptions) {
  const candidates = shortlistCloudBid(obs, system, baseline);
  if (options.purpose === 'hint' && !candidates.length && obs.seat === obs.actingSeat
      && obs.legalCalls.some(call => sameCall(baseline, call))
      && legalCalls(obs.auction, obs.seat).some(call => sameCall(baseline, call))) {
    const meaning = publicCallMeaningAt([...obs.auction, { seat: obs.seat, call: baseline }], obs.auction.length, system);
    candidates.push({ id: callId(baseline), value: baseline, evidence: {
      localChoice: 'fixed', ...(meaning.defined && { role: meaning.role, intent: meaning.intent,
        ...(meaning.description && { meaning: meaning.description.slice(0, 320) }) })
    } });
  }
  return decide(obs, system, candidates, options);
}

export function decideCloudPlay(obs: PlayObservation, system: BiddingSystem, baseline: string, decision: PlayDecision | null,
  options: CloudStrategyOptions) {
  const candidates = shortlistCloudPlay(obs, baseline, decision);
  if (options.purpose === 'hint' && !candidates.length) {
    const hand = visibleActingHand(obs);
    if (hand && obs.legalCards.some(card => card.id === baseline) && legalCards(hand, obs.currentTrick).some(card => card.id === baseline)) {
      candidates.push({ id: baseline, value: baseline, evidence: { localChoice: 'fixed' } });
    }
  }
  return decide(obs, system, candidates, options);
}
