import { describe, expect, it } from 'vitest';
import { parseAuction } from './fixtures/android-stack-incident';
import { SEATS, type Card, type Suit } from '../src/core/types';
import { legalCalls } from '../src/core/auction';
import type { BiddingObservation } from '../src/ai/observation';
import { chooseBid, describeCall } from '../src/ai/bidding';
import { chooseBid as frozenChooseBid } from '../src/ai/natural-v329/bidding';
import { analyzeAuctionSemantics, isArtificialBidAt, publicCallMeaningAt, publicPlayerConstraints, publicKeycardTrumpAt } from '../src/ai/bidding-semantics';
import { assessCandidates } from '../src/ai/constrained-sl';
import { fourthSuitHistory } from '../src/ai/fourth-suit';

const hand=(text:string):Card[]=>text.split('.').flatMap((p,i)=>[...p].map(r=>{
 const suit=(['S','H','D','C'] as Suit[])[i],rank='23456789TJQKA'.indexOf(r)+2;
 return {suit,rank,id:`${suit}${rank}`};
}));
const obs=(text:string,cards:string):BiddingObservation=>{
 const auction=parseAuction(text),seat=SEATS[auction.length%4];
 return {board:1,seat,actingSeat:seat,phase:'auction',vulnerability:'None',auction,hand:hand(cards),legalCalls:legalCalls(auction,seat)};
};
const meaning=(a:string)=>{const auction=parseAuction(a);return publicCallMeaningAt(auction,auction.length-1,'two-over-one');};
describe('Natural fourth-suit game force overlay',()=>{
 it.each(['1C P 1H P 1S P 2D','1H P 1S P 2C P 2D','1S P 2C P 2D P 2H','1C P 1D P 1H P 1S','P P 1C P 1D P 1H P 1S'])('recognizes quiet %s as artificial GF',text=>{
  const a=parseAuction(text),m=meaning(text);
  expect(m).toMatchObject({role:'fourth-suit',artificial:true,forcing:'game',suitMinimums:{},stopperSources:[]});
  expect(isArtificialBidAt(a,a.length-1,'two-over-one')).toBe(true);
  const last=a.at(-1)!;
  if(last.call.kind!=='bid'||last.call.strain==='NT')throw new Error('Expected fourth suit');
  expect(publicPlayerConstraints(a,last.seat,'two-over-one').suitMinimums[last.call.strain]).toBe(0);
  expect(describeCall(a.slice(0,-1),last.seat,last.call,'two-over-one')).toContain('逼叫进局');
 });
 it('persists beyond a natural answer and a later below-game preference',()=>{
  for(const text of ['1D P 1S P 2C P 2H P 2NT P','1D P 1S P 2C P 2H P 3C P 3D P']) {
   const o=obs(text,'AQJ52.83.KT7.J64');
   expect(analyzeAuctionSemantics(o.auction,o.seat,'two-over-one')).toMatchObject({forcing:'game',mustBid:true});
   expect(chooseBid(o,'two-over-one').kind).toBe('bid');
   expect(assessCandidates(o,'two-over-one').find(c=>c.call.kind==='pass')?.allowed).toBe(false);
  }
 });
 it('stops at a genuine game and retains penalty defence after an overcall',()=>{
  expect(analyzeAuctionSemantics(parseAuction('1D P 1S P 2C P 2H P 3NT P'),'S','two-over-one').mustBid).toBe(false);
  const doubled=parseAuction('1D P 1S P 2C P 2H X');
  expect(analyzeAuctionSemantics(doubled,'N','two-over-one')).toMatchObject({forcing:'game',mustBid:true});
  const competing=parseAuction('1D P 1S P 2C P 2H 3H');
  expect(analyzeAuctionSemantics(competing,'N','two-over-one')).toMatchObject({forcing:'game',mustBid:false});
 });
 it('minimum and extra stopper answers are real NT and remain GF below game',()=>{
  const a=obs('P 1D P 1S P 2C P 2H P','K.AJ.K9863.QJT74');
  expect(chooseBid(a,'two-over-one')).toEqual({kind:'bid',level:2,strain:'NT'});
  const b=obs('P 1D P 1S P 2C P 2H P','K.AJ.K9863.AQJT4');
  expect(chooseBid(b,'two-over-one')).toEqual({kind:'bid',level:3,strain:'NT'});
  expect(meaning('1D P 1S P 2C P 2H P 2NT')).toMatchObject({forcing:'game',artificial:false,stopperSources:[{suit:'H',seat:'N'}]});
 });
 it('does not invent the asked stopper in a hand without one',()=>{
  const o=obs('1D P 1S P 2C P 2H P','K2.82.AK963.KJT4');
  const c=chooseBid(o,'two-over-one');expect(c.kind==='bid'&&c.strain==='NT').toBe(false);
  const nt=assessCandidates(o,'two-over-one').find(c=>c.call.kind==='bid'&&c.call.level===3&&c.call.strain==='NT');
  expect(nt?.reasons).toContain('nt-stopper');
 });
 it('a forced four-card minor preference does not invent five cards',()=>{
  const o=obs('1C P 1H P 1S P 2D P','KJ32.82.432.AKJ2'),c=chooseBid(o,'two-over-one');
  expect(c.kind).toBe('bid');
  const m=publicCallMeaningAt([...o.auction,{seat:o.seat,call:c}],o.auction.length,'two-over-one');
  for(const suit of ['C','D','H','S'] as Suit[])expect(o.hand.filter(x=>x.suit===suit).length).toBeGreaterThanOrEqual(m.suitMinimums[suit]??0);
 });
 it('a cheapest three-level NT answer does not invent extra strength',()=>{
  const o=obs('1H P 1S P 2D P 3C P','K2.AQ983.QT84.K2'),c=chooseBid(o,'two-over-one');
  expect(c).toEqual({kind:'bid',level:3,strain:'NT'});
  expect(publicCallMeaningAt([...o.auction,{seat:o.seat,call:c}],o.auction.length,'two-over-one').hcpRange?.min).toBe(12);
 });
 it('does not create a trump fit from artificial one-level spades',()=>{
  const a=parseAuction('1C P 1D P 1H P 1S P 2NT P 4NT');
  expect(publicPlayerConstraints(a.slice(0,-1),'S','two-over-one').suitMinimums.S).toBe(0);
  expect(publicKeycardTrumpAt(a,a.length-1,'two-over-one')).toBeUndefined();
 });
 it.each(['1D X 1S P 2C P 2H','1D P 1S 2H 3C P 3H','P P 1S P 2C P 2D'])('preserves competition and Drury at %s',text=>{
  expect(fourthSuitHistory(parseAuction(text),'two-over-one')).toBeUndefined();
 });
 it('SAYC keeps its existing one-round meaning and non-FSF Natural choice stays frozen',()=>{
  const a=parseAuction('1D P 1S P 2C P 2H P');
  expect(analyzeAuctionSemantics(a,'N','sayc').forcing).toBe('one-round');
  const o=obs('1D P','AQ83.KT42.73.Q85');
  expect(chooseBid(o,'two-over-one')).toEqual(frozenChooseBid(o,'sayc'));
 });
});
