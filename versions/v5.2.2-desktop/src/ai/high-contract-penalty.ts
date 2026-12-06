import { auctionStatus, sameCall } from '../core/auction';
import { scoreContract } from '../core/scoring';
import { PASS, SUITS, isVulnerable, nextSeat, partnerOf, sideOf, type Call } from '../core/types';
import { evaluateHand } from './bidding-legacy';
import { analyzeAuctionSemantics, classifyDoubleAt, isArtificialBidAt, publicCallMeaningAt, publicPlayerConstraints } from './bidding-semantics';
import { countDefensiveQuickTricks, estimateNoTrumpDefense } from './competition';
import type { BiddingObservation } from './observation';
import type { BiddingSystem } from './systems';
import { evaluateSuitFit } from './suit-evaluation';

type Range = { min: number; max: number };
type Bid = Extract<Call, { kind: 'bid' }>;
export interface HighContractPenaltyAssessment {
  target: Bid; ownHcp: number;
  partner: { range: Range; estimate: number; known: boolean; sources: number[];
    creditEvidence: 'positive-public-strength' | 'neutral-or-upper-bound-only' };
  enemy: { range: Range; estimate: number };
  defenseTarget: number;
  strength: { estimate: number; threshold: number; supported: boolean };
  forecast: { ownTricks: number; partnerContribution: number; tricks: number; discounts: { reason: string; tricks: number }[] };
  resources: { onLead: boolean; quickTricks: number; cashable: number; projectedTricks: number;
    exposedEnemySource: boolean; topTrumpRun: number; entries: number };
  certificate: boolean; qualifies: boolean; reasons: string[]; uncertainty: string[]; contradictions: string[];
}

/** Deterministic own-hand/public-auction policy, not a calibrated probability model.
 * HCP bands support a defensive judgement; they are never converted to certain tricks. */
export function evaluateHighContractPenalty(obs: BiddingObservation, system: BiddingSystem): HighContractPenaltyAssessment | undefined {
  if (system === 'natural-lite' || !obs.legalCalls.some(c => c.kind === 'double')) return undefined;
  const { lastBid, ended, doubled } = auctionStatus(obs.auction);
  if (ended || doubled || lastBid?.call.kind !== 'bid' || sideOf(lastBid.seat) === sideOf(obs.seat)) return undefined;
  const target = lastBid.call, index = obs.auction.indexOf(lastBid);
  if (target.level < (target.strain === 'NT' ? 3 : 4) || isArtificialBidAt(obs.auction, index, system)
    || classifyDoubleAt([...obs.auction, { seat: obs.seat, call: { kind: 'double' } }], obs.auction.length, system) !== 'penalty') return undefined;

  const { hcp: ownHcp, lengths } = evaluateHand(obs.hand), remaining = Math.max(0, 40 - ownHcp);
  const partnerPublic = publicPlayerConstraints(obs.auction, partnerOf(obs.seat), system);
  const contradictions: string[] = [], reasons: string[] = [], uncertainty: string[] = [];
  // Restrict point evidence to actual HCP promises. Distribution/support points,
  // a high opposing contract, and earlier high penalty X do not create HCP.
  const sources = partnerPublic.pointSources.filter(source => source.type === 'hcp');
  const acceptedSources: number[] = [];
  let range: Range = { min: 0, max: remaining };
  for (const source of sources) {
    const next = { min: Math.max(range.min, source.range.min), max: Math.min(range.max, source.range.max) };
    if (next.min > next.max) contradictions.push(`partner-HCP-promise-infeasible:${source.index}:${source.range.min}-${source.range.max}`);
    else { range = next; acceptedSources.push(source.index); }
  }
  // Equal remaining-card allocation is an explicitly uncertain neutral estimate,
  // clamped by reliable partner promises, not an invented fixed partner hand.
  const partnerEstimate = Math.max(range.min, Math.min(range.max, remaining / 3));
  const positivePublicStrength = range.min > 0 && acceptedSources.some(index=>obs.auction[index].call.kind!=='pass');
  const partner = { range, estimate: partnerEstimate, known: acceptedSources.length > 0, sources: acceptedSources,
    creditEvidence: positivePublicStrength ? 'positive-public-strength' as const : 'neutral-or-upper-bound-only' as const };
  const enemy = { range: { min: remaining - range.max, max: remaining - range.min }, estimate: remaining - partnerEstimate };
  const ownPublic = publicPlayerConstraints(obs.auction, obs.seat, system).hcpRange;
  if (ownPublic && (ownHcp < ownPublic.min || ownHcp > ownPublic.max)) contradictions.push(`own-HCP-promise-vs-hand:${ownPublic.min}-${ownPublic.max}:${ownHcp}`);
  const enemySeats = [lastBid.seat, partnerOf(lastBid.seat)];
  const enemyPublic = enemySeats.map(seat => publicPlayerConstraints(obs.auction, seat, system));
  const enemyMinimum = enemyPublic.reduce((sum, p) => sum + (p.hcpRange?.min ?? 0), 0);
  if (enemyMinimum > enemy.range.max) contradictions.push(`enemy-HCP-promises-exceed-40-point-constraint:${enemyMinimum}>${enemy.range.max}`);
  uncertainty.push(partner.known ? 'partner-HCP-range-is-public-promise-not-visible-cards' : 'partner-HCP-unknown-neutral-remaining/3-is-only-an-estimate');
  uncertainty.push('enemy-high-call-is-not-proof-of-its-HCP-or-making-tricks');

  const defenseTarget = 8 - target.level;
  // Five defensive tricks against 3NT need markedly more strength than one
  // against a grand slam. These deliberately coarse bands are policy, not fitted data.
  const threshold = ({ 3: 24, 4: 23, 5: 20, 6: 17, 7: 14 } as Record<number, number>)[target.level]
    - Number(target.level === 4 && isVulnerable(obs.vulnerability,lastBid.seat));
  const strength = { estimate: ownHcp + partnerEstimate, threshold, supported: ownHcp + partnerEstimate >= threshold };
  const declarer = obs.auction.find(e => sideOf(e.seat) === sideOf(lastBid.seat) && e.call.kind === 'bid' && e.call.strain === target.strain)!.seat;
  const onLead = nextSeat(declarer) === obs.seat;
  const tops = SUITS.map(suit => {
    let n = 0; while (obs.hand.some(c => c.suit === suit && c.rank === 14 - n)) n++; return n;
  });
  const quickTricks = countDefensiveQuickTricks(obs.hand);
  const entries = tops.filter(n => n > 0).length;
  let cashable = 0, projectedTricks = 0, exposedEnemySource = false, topTrumpRun = 0, certificate = false;
  let ownTricks = 0, partnerContribution = 0;
  const discounts: {reason:string;tricks:number}[] = [];
  // HCP is a supporting ceiling on potential partner winners, never certain
  // tricks. Unknown cards receive at most one estimated supporting trick and
  // only when existing defensive controls provide a plausible route to it.
  const partnerPotential = Math.min(positivePublicStrength ? 2 : 1, partnerEstimate / 8);
  const interactionSupported = quickTricks >= 2 && entries >= 1 || partner.range.min >= 10;
  if (target.strain === 'NT') {
    const nt = estimateNoTrumpDefense(obs, lastBid, system);
    cashable = onLead ? tops.reduce((a, b) => a + b, 0) : 0;
    certificate = cashable >= defenseTarget;
    exposedEnemySource = nt.exposed;
    ownTricks = Math.max(nt.tricks, quickTricks);
    const access = onLead || interactionSupported && entries >= 1;
    if (interactionSupported && access) {
      // The established long-source estimator already uses partner's public
      // length/entries. Do not count that same partner support a second time.
      partnerContribution = Math.max(0,partnerPotential-Math.max(0,nt.tricks-quickTricks));
    }
    if (!access) { discounts.push({reason:'off-lead-access-not-established',tricks:Math.max(0,ownTricks-0.5)}); reasons.push('off-lead-access-not-established'); }
    if (exposedEnemySource && !certificate) discounts.push({reason:'exposed-public-enemy-running-suit',tricks:1.5});
    if (exposedEnemySource) reasons.push('exposed-public-enemy-running-suit');
    if (certificate) reasons.push('opening-lead-top-cards-cover-defense-target');
  } else {
    const trump = target.strain, trumpIndex = SUITS.indexOf(trump);
    topTrumpRun = tops[trumpIndex];
    const trumpQuick = countDefensiveQuickTricks(obs.hand.filter(c => c.suit === trump));
    const sideQuick = Math.max(0, quickTricks - trumpQuick);
    const enemyLongTrump = enemyPublic.some(p => p.suitMinimums[trump] >= 6);
    const trumpControl = topTrumpRun > 0 || lengths[trump] >= 2 && obs.hand.some(c => c.suit === trump && c.rank >= 11);
    // Short uncontrolled trumps cannot protect side kings from a long enemy
    // trump source. No universal four-trump/two-queen gate is imposed.
    const sideDiscount = !trumpControl && enemyLongTrump ? 1 : !trumpControl ? 0.5 : 0;
    ownTricks = Math.max(topTrumpRun, trumpQuick) + sideQuick;
    if (sideDiscount) discounts.push({reason:'side-winners-exposed-to-trump-control',tricks:Math.min(sideQuick,sideDiscount)});
    if (interactionSupported && trumpControl) partnerContribution = partnerPotential;
    certificate = topTrumpRun >= defenseTarget;
    cashable = topTrumpRun;
    // At nonvulnerable game, an uncertain supporting trick does not justify the
    // same speculative risk for a smaller penalty. This is an explicit decision
    // discount, not a claim that vulnerability changes the physical cards.
    if (target.level === 4 && !isVulnerable(obs.vulnerability,lastBid.seat) && !certificate)
      discounts.push({reason:'nonvulnerable-game-uncertainty-margin',tricks:0.5});
    if (!trumpControl) reasons.push('side-winners-exposed-to-trump-control');
    if (certificate) reasons.push('top-trump-run-covers-defense-target');
    uncertainty.push('side-suit-winners-may-be-ruffed-or-blocked');
  }
  projectedTricks = Math.min(13,Math.max(cashable,Math.max(0,ownTricks + partnerContribution - discounts.reduce((sum,d)=>sum+d.tricks,0))));
  const forecast = { ownTricks,partnerContribution,tricks:projectedTricks,discounts };
  const qualifies = certificate || forecast.tricks >= defenseTarget;
  reasons.push(strength.supported ? 'HCP-reference-band-supported-not-decisive' : 'HCP-reference-band-low-not-a-veto');
  reasons.push(qualifies ? 'forecast-covers-defense-target' : 'forecast-below-defense-target');
  uncertainty.push(partnerContribution>0 ? 'partner-contribution-is-a-discounted-resource-estimate-not-visible-winners' : 'no-access-supported-partner-winners-credited');
  uncertainty.push('projected-tricks-are-resource-estimates-not-guaranteed-tricks');
  return { target, ownHcp, partner, enemy, defenseTarget, strength, forecast,
    resources: { onLead, quickTricks, cashable, projectedTricks, exposedEnemySource, topTrumpRun, entries },
    certificate, qualifies, reasons, uncertainty, contradictions };
}

/** One final rule for pass, X and natural alternatives, independent of model rank. */
export function finalizeHighContractPenalty(obs: BiddingObservation, system: BiddingSystem, selected: Call):
  { call: Call; assessment: HighContractPenaltyAssessment } | undefined {
  const assessment = evaluateHighContractPenalty(obs, system);
  if (!assessment) return undefined;
  let call = selected;
  if (!assessment.qualifies) {
    if (selected.kind === 'double') call = PASS;
  } else if (selected.kind === 'pass' || selected.kind === 'double') call = { kind: 'double' };
  else if (selected.kind === 'bid') {
    const meaning = publicCallMeaningAt([...obs.auction, { seat: obs.seat, call: selected }], obs.auction.length, system);
    if (meaning.defined && !meaning.artificial) {
      // Preserve the bounded existing 3NT/source alternative ceiling, but use
      // exactly the final defensive forecast for its penalty score as well.
      const defenders = Math.floor(assessment.forecast.tricks);
      const down = Math.max(1, defenders - assessment.defenseTarget + 1);
      const lastBid = auctionStatus(obs.auction).lastBid!;
      const penaltyScore = -scoreContract({ ...assessment.target, doubled: 1 }, 6 + assessment.target.level - down,
        isVulnerable(obs.vulnerability, lastBid.seat)).total;
      const ownScore = scoreContract({ ...selected, doubled: 0 }, selected.level + 6, isVulnerable(obs.vulnerability, obs.seat)).total;
      const own = ownNaturalPlausibility(obs,system,selected,assessment);
      const legacy = compareHighThreeNoTrumpPenalty(obs,system,selected,assessment);
      if (legacy === true || legacy === undefined && (!own.plausible || penaltyScore > ownScore)) call = { kind: 'double' };
      assessment.reasons.push(`natural-alternative-comparison:forecast=${assessment.forecast.tricks}:penalty=${penaltyScore}:own-made=${ownScore}:public-fit=${own.fit}:own-points=${own.points}:own-needed=${own.needed}:own-plausible=${own.plausible}:bounded-3NT=${legacy ?? 'none'}`);
    }
  }
  if (!obs.legalCalls.some(c => sameCall(c, call))) call = selected;
  return { call, assessment };
}

/** The retained supported 3NT/source comparison uses the same final forecast. */
export function compareHighThreeNoTrumpPenalty(obs:BiddingObservation,system:BiddingSystem,own:Call,
  assessment=evaluateHighContractPenalty(obs,system)):boolean|undefined {
  if ((system!=='sayc'&&system!=='two-over-one')||own.kind!=='bid'||own.level>5||!assessment?.qualifies
    ||assessment.target.level!==3||assessment.target.strain!=='NT'||analyzeAuctionSemantics(obs.auction,obs.seat,system).mustBid) return undefined;
  const m=publicCallMeaningAt([...obs.auction,{seat:obs.seat,call:own}],obs.auction.length,system);
  if(!m.defined||m.artificial)return undefined;
  if(!ownNaturalPlausibility(obs,system,own,assessment).plausible)return undefined;
  const last=auctionStatus(obs.auction).lastBid!,nt=estimateNoTrumpDefense(obs,last,system);
  if(nt.tricks<5||nt.source&&own.strain!==nt.source)return undefined;
  const defenders=Math.floor(assessment.forecast.tricks);
  const penalty=-scoreContract({...assessment.target,doubled:1},13-defenders,isVulnerable(obs.vulnerability,last.seat)).total;
  const ceiling=scoreContract({...own,doubled:0},13,isVulnerable(obs.vulnerability,obs.seat)).total;
  return penalty>ceiling;
}

function ownNaturalPlausibility(obs:BiddingObservation,system:BiddingSystem,own:Bid,a:HighContractPenaltyAssessment) {
  const p=publicPlayerConstraints(obs.auction,partnerOf(obs.seat),system);
  const fit=own.strain==='NT'||obs.hand.filter(c=>c.suit===own.strain).length+p.suitMinimums[own.strain]>=8;
  const points=(own.strain==='NT'?a.ownHcp:evaluateSuitFit(obs.hand,own.strain,p.suitMinimums[own.strain]).totalPoints)+a.partner.estimate;
  const needed=own.level>=6?(own.level===7?37:33):own.strain==='NT'?(own.level>=5?31:own.level===4?29:25)
    :own.level>=5?28:['H','S'].includes(own.strain)?25:26;
  return {fit,points,needed,plausible:fit&&points>=needed};
}
