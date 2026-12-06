import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { legalCalls } from '../src/core/auction';
import { SEATS, type AuctionEntry, type Call, type Strain, type Suit, type Vulnerability } from '../src/core/types';
import type { BiddingObservation } from '../src/ai/observation';
import { evaluateHighContractPenalty, finalizeHighContractPenalty } from '../src/ai/high-contract-penalty';
import { assessCandidates } from '../src/ai/constrained-sl';
import { publicCallMeaningAt } from '../src/ai/bidding-semantics';

const source=readFileSync('tests/penalty-overbid.test.ts','utf8');
const fixture=(name:string)=>source.match(new RegExp(`const ${name} = '([^']+)';`))![1].split(' ')[0];
function position(holding:string,prefix:string,vulnerability:Vulnerability='EW'):BiddingObservation {
 const auction:AuctionEntry[]=prefix.split(' ').map((token,i)=>({seat:SEATS[i%4],call:token==='P'?{kind:'pass'}:{kind:'bid',level:+token[0],strain:token.slice(1) as Strain}}));
 const seat=SEATS[auction.length%4];
 const hand=holding.split('.').flatMap((r,i)=>[...r].map(symbol=>{const suit=(['S','H','D','C'] as Suit[])[i],rank='23456789TJQKA'.indexOf(symbol)+2;return {suit,rank,id:`${suit}${rank}`};}));
 return {phase:'auction',board:1,auction,seat,actingSeat:seat,hand,vulnerability,legalCalls:legalCalls(auction,seat)};
}
describe('v361 public-information defensive forecast invariants',()=>{
 it.each(['sayc','two-over-one','precision'] as const)('%s uses one final forecast for qualification and candidate',system=>{
  for(const [name,prefix] of [['strongDiamondDefense','1D 1S P 3NT'],['madeWithSameHcp','1D 1S P 3NT'],['opponentsCanRunSpades','1D 2S P 3NT']] as const){
   const obs=position(fixture(name),prefix),before=structuredClone(obs),a=evaluateHighContractPenalty(obs,system)!;
   expect(a).toBeDefined();expect(a.qualifies).toBe(a.certificate||a.forecast.tricks>=a.defenseTarget);
   expect(a.resources.projectedTricks).toBe(a.forecast.tricks);
   expect(a.forecast.tricks).toBeGreaterThanOrEqual(a.resources.cashable);
   const x=assessCandidates(obs,system).find(c=>c.call.kind==='double')!;
   expect(x.allowed).toBe(a.qualifies);expect(x.meaning.hcpRange).toBeUndefined();expect(x.meaning.suitMinimums).toEqual({});
   expect(obs).toEqual(before);expect(evaluateHighContractPenalty(structuredClone(obs),system)).toEqual(a);
  }
 });
 it('lets a mathematical opening-lead certificate override a low HCP reference band',()=>{
  const obs=position('T432.T764.A754.7','7NT','None'),a=evaluateHighContractPenalty(obs,'sayc')!;
  expect(a.ownHcp).toBe(4);expect(a.certificate).toBe(true);expect(a.qualifies).toBe(true);
  expect(a.partner.range).toEqual({min:0,max:36});expect(a.partner.estimate).toBe(12);expect(a.partner.known).toBe(false);
  expect(a.forecast.partnerContribution).toBe(0);expect(a.forecast.tricks).toBe(1);
  const m=publicCallMeaningAt([...obs.auction,{seat:obs.seat,call:{kind:'double'}}],obs.auction.length,'sayc');
  expect(m.description).toBe('惩罚性加倍，预计能击宕对方定约，请同伴防守');expect(m.hcpRange).toBeUndefined();
 });
 it('accounts for an unknown partner without declaring unseen defensive winners certain',()=>{
  const onLead=position(fixture('strongDiamondDefense'),'6NT'),offLead=position(fixture('strongDiamondDefense'),'6NT P P');
  const a=evaluateHighContractPenalty(onLead,'sayc')!,b=evaluateHighContractPenalty(offLead,'sayc')!;
  expect(a.certificate).toBe(true);expect(b.certificate).toBe(false);expect(b.forecast.tricks).toBeGreaterThanOrEqual(2);expect(b.qualifies).toBe(true);
  expect(b.uncertainty.join(' ')).toContain('estimate');expect(b.partner.estimate+b.enemy.estimate+b.ownHcp).toBe(40);
 });
 it('keeps the supported old 3NT alternative comparison while forecasting defense',()=>{
  for(const vulnerability of ['EW','Both'] as const){
   const obs=position(fixture('strongDiamondDefense'),'1D 1S 2D 3NT',vulnerability);
   const a=evaluateHighContractPenalty(obs,'sayc')!;
   const selected:Call={kind:'bid',level:5,strain:'D'};
   const final=finalizeHighContractPenalty(obs,'sayc',selected)!;
   expect(final.call.kind).toBe(vulnerability==='EW'?'double':'bid');
   expect(a.forecast.partnerContribution).toBe(0); // public long-source support already included
  }
 });
 it('never projects more than thirteen physical defensive tricks',()=>{
  // Structural boundary only: one valid thirteen-card hand, no complete deal.
  const obs=position('AKQJT98765432...','7S','None');
  const a=evaluateHighContractPenalty(obs,'sayc')!;
  expect(a.forecast.tricks).toBe(13);expect(a.qualifies).toBe(true);
  expect(finalizeHighContractPenalty(obs,'sayc',{kind:'pass'})!.call).toEqual({kind:'double'});
 });
 it('does not upgrade upper-bound-only partner pass evidence into positive strength credit',()=>{
  const obs=position(fixture('strongDiamondDefense'),'1C 1S P 6NT');
  const a=evaluateHighContractPenalty(obs,'precision')!;
  expect(a.partner.creditEvidence).toBe('neutral-or-upper-bound-only');
  expect(a.forecast.partnerContribution).toBeLessThanOrEqual(1);
 });
});
