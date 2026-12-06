import { partnerOf, sideOf, SUITS, type AuctionEntry, type Call, type Seat, type Suit } from '../core/types';
import { bidValue, sameCall, legalCalls } from '../core/auction';
import { evaluateHand } from './bidding-legacy';
import * as frozen from './natural-v329/bidding-semantics';
import { chooseBid as frozenChooseBid } from './natural-v329/bidding';
import { hasDruryHistory } from './drury';
import type { BiddingObservation } from './observation';
import type { BiddingSystem } from './systems';
import type { AuctionSemantics, PublicCallMeaning } from './bidding-semantics';

type Bid = Extract<Call, {kind:'bid'}>;
const gameLevel = (s: string) => s === 'NT' ? 3 : s === 'H' || s === 'S' ? 4 : 5;
const bid = (level:number, strain:Bid['strain']):Bid => ({kind:'bid',level,strain});
const entries = (a:AuctionEntry[]) => a.flatMap((e,index)=>e.call.kind==='bid'?[{...e,call:e.call,index}]:[]);

/** Natural-only overlay. Recognition reads the call's own public prefix. The
 * three preceding suits must be natural; earlier enemy action retains its
 * existing competitive convention. Passed hands and 1C-1D-1H-1S are included. */
export function fourthSuitPlatform(auction:AuctionEntry[], seat:Seat, system:BiddingSystem) {
 if(system!=='two-over-one'||hasDruryHistory(auction,system))return undefined;
 const all=entries(auction),opening=all[0];
 if(!opening||opening.call.level!==1||opening.call.strain==='NT')return undefined;
 const us=all.filter(e=>sideOf(e.seat)===sideOf(opening.seat));
 if(us.length!==3||seat!==partnerOf(opening.seat))return undefined;
 const [o,r,re]=us;
 if(r.seat!==seat||re.seat!==o.seat||us.some(e=>e.call.strain==='NT')
   ||new Set(us.map(e=>e.call.strain)).size!==3
   ||auction.slice(opening.index+1).some(e=>sideOf(e.seat)!==sideOf(seat)&&e.call.kind!=='pass')
   ||us.some(e=>frozen.isArtificialBidAt(auction,e.index,'sayc')))return undefined;
 const suit=SUITS.find(s=>!us.some(e=>e.call.strain===s))!;
 const opener=frozen.publicPlayerConstraints(auction,opening.seat,'sayc');
 const passed=auction.slice(0,opening.index).some(e=>e.seat===seat&&e.call.kind==='pass');
 const openerMinimum=opener.hcpRange?.min??12;
 const minimum=passed?10:Math.max(10,25-openerMinimum);
 return {opening:o,response:r,rebid:re,suit,minimum,passed,openerMinimum};
}

export function fourthSuitHistory(auction:AuctionEntry[],system:BiddingSystem) {
 if(system!=='two-over-one')return undefined;
 for(let i=0;i<auction.length;i++) {
  const e=auction[i];if(e.call.kind!=='bid'||e.call.strain==='NT')continue;
  const platform=fourthSuitPlatform(auction.slice(0,i),e.seat,system);
  if(platform&&e.call.strain===platform.suit)return {...platform,ask:{...e,call:e.call,index:i}};
 }
 return undefined;
}

export function fourthSuitSemantics(auction:AuctionEntry[],seat:Seat,system:BiddingSystem):AuctionSemantics|undefined {
 const ctx=fourthSuitHistory(auction,system);
 if(!ctx||sideOf(seat)!==sideOf(ctx.opening.seat))return undefined;
 const after=entries(auction).filter(e=>e.index>ctx.ask.index);
 const reached=after.some(e=>sideOf(e.seat)===sideOf(seat)&&e.call.level>=gameLevel(e.call.strain));
 const last=entries(auction).at(-1)!;
 // A competitive pass preserves the game force and permits penalty defence;
 // a double of our below-game contract does not release the obligation.
 if(reached)return undefined; // existing game/slam continuations regain control
 return {forcing:'game',convention:'fourth-suit',
  mustBid:!reached&&sideOf(last.seat)===sideOf(seat),currentContractArtificial:last.index===ctx.ask.index};
}

/** Inquiry and simple natural answers have explicit promises rather than
 * borrowing the old one-round force, artificial suit length or NT shape. */
export function fourthSuitMeaning(auction:AuctionEntry[],index:number,system:BiddingSystem):PublicCallMeaning|undefined {
 const prefix=auction.slice(0,index+1),ctx=fourthSuitHistory(prefix,system),e=prefix[index];
 if(!ctx||!e||sideOf(e.seat)!==sideOf(ctx.opening.seat)||index<ctx.ask.index)return undefined;
 if(index===ctx.ask.index)return {index,seat:e.seat,defined:true,role:'fourth-suit',roleLabel:'第四花色逼局',artificial:true,
  suitMinimums:{},stopperSources:[],hcpRange:{min:ctx.minimum,max:ctx.passed?12:37},forcing:'game',invitation:false,intent:'inquiry',
  request:'继续描述真实支持、第四花色止张或额外套长；本方成局前持续逼叫',
  description:ctx.passed?'重新估值后具备进局实力，人工第四花色，逼叫进局，不保证该花色长度':`${ctx.minimum}个大牌点以上，人工第四花色，逼叫进局，不保证该花色长度`};
 const before=auction.slice(0,index),state=fourthSuitSemantics(before,e.seat,system);
 if(!state)return undefined;
 if(e.call.kind!=='bid') {
  const m=frozen.publicCallMeaningAt(prefix,index,'sayc') as PublicCallMeaning;
  return {...m,forcing:'none',description:e.call.kind==='pass'&&state.mustBid?'第四花色逼局尚未完成，仍需继续叫牌':m.description};
 }
 const opponents=before.slice(ctx.ask.index+1).some(p=>sideOf(p.seat)!==sideOf(e.seat)&&p.call.kind==='bid');
 if(opponents) {
  const m=frozen.publicCallMeaningAt(prefix,index,'sayc') as PublicCallMeaning;
  return e.call.level>=gameLevel(e.call.strain)?m:{...m,forcing:'game',invitation:false,description:`${m.roleLabel}，第四花色逼局继续`};
 }
 if(e.call.level>=4&&e.call.strain==='NT')return undefined;
 const ours=entries(before).filter(p=>sideOf(p.seat)===sideOf(e.seat));
 const firstAnswer=ours.at(-1)?.index===ctx.ask.index;
 const suit=e.call.strain,atGame=e.call.level>=gameLevel(suit);
 const m:PublicCallMeaning={index,seat:e.seat,defined:true,role:suit==='NT'?'fourth-suit-nt-answer':'natural-repeat',
  roleLabel:suit==='NT'?'第四花色后的无将回答':'第四花色后的自然描述',artificial:false,suitMinimums:{},stopperSources:[],
  forcing:atGame?'none':'game',invitation:false,intent:atGame?'signoff':'answer'};
 if(suit==='NT') {
  // Opener's NT answer promises the asked stopper; responder's NT can rely
  // on that public answer and therefore does not invent a second stopper.
  const priorAnswer=entries(before).find(p=>p.index>ctx.ask.index&&p.seat===partnerOf(e.seat)&&p.call.strain==='NT');
  if(!priorAnswer)m.stopperSources=[{suit:ctx.suit,index,seat:e.seat}];
  if(firstAnswer) {
   const canAnswerTwoNT=legalCalls(before,e.seat).some(c=>sameCall(c,bid(2,'NT')));
   m.hcpRange={min:e.call.level===2||!canAnswerTwoNT?12:15,max:e.call.level===2?14:21};
  }
  m.description=`自然无将，${priorAnswer?'同伴已显示第四花色止张':'保证第四花色止张'}，${atGame?'已到局':'继续逼局'}`;
 } else {
  const partnerBids=ours.filter(p=>p.seat===partnerOf(e.seat)&&p.index!==ctx.ask.index);
  const own=ours.filter(p=>p.seat===e.seat&&p.index!==ctx.ask.index);
  const supported=partnerBids.some(p=>p.call.strain===suit);
  const previous=own.filter(p=>p.call.strain===suit).length;
  const major=suit==='H'||suit==='S';
  const originalMinor=!major&&ctx.opening.call.strain===suit&&e.seat===ctx.opening.seat;
  // Repeating the original minor can be the forced preference with no
  // stopper or useful support. It adds no length beyond that natural opening.
  const minimum=supported?(major?3:4):previous?(firstAnswer&&major&&ctx.opening.call.strain===suit?6:originalMinor?(suit==='C'?3:4):5):4;
  m.role=supported?'natural-support':previous?'natural-repeat':'natural-second-suit';
  m.suitMinimums={[suit]:minimum};m.suitMinimum=minimum;
  m.description=`自然${supported?'支持':'套长'}，${minimum}张以上，${atGame?'已到局':'继续逼局'}`;
 }
 return m;
}

/** A passed hand retains its public 10-12 point ceiling. Long-card
 * revaluation plus opener's published minimum must still reach game values. */
export function qualifiesFourthSuit(obs:BiddingObservation,platform:NonNullable<ReturnType<typeof fourthSuitPlatform>>):boolean {
 const {hcp,lengths}=evaluateHand(obs.hand);
 const value=hcp+(platform.passed?Object.values(lengths).reduce((n,v)=>n+Math.max(0,v-4),0):0);
 return hcp>=platform.minimum&&(!platform.passed||hcp<=12&&value+platform.openerMinimum>=25);
}

/** Rule choice is deliberately bounded to the new agreement. Outside this
 * platform/history the caller continues through the unchanged Natural route. */
export function chooseFourthSuitBid(obs:BiddingObservation,system:BiddingSystem,selected?:Call):Call|undefined {
 const ctx=fourthSuitHistory(obs.auction,system),platform=fourthSuitPlatform(obs.auction,obs.seat,system);
 if(!ctx&&!platform)return undefined;
 const available=(c:Call)=>obs.legalCalls.find(x=>sameCall(x,c));
 const cheapest=(s:Bid['strain'])=>obs.legalCalls.filter((c):c is Bid=>c.kind==='bid'&&c.strain===s).sort((a,b)=>bidValue(a)-bidValue(b))[0];
 const {hcp,lengths}=evaluateHand(obs.hand);
 const stopper=(s:Suit)=>{const r=obs.hand.filter(c=>c.suit===s).map(c=>c.rank);return r.includes(14)||r.includes(13)&&r.length>=2||r.includes(12)&&r.length>=3;};
 if(platform) {
  const old=selected??frozenChooseBid(obs,'sayc'),isFourth=old.kind==='bid'&&old.strain===platform.suit;
  if(qualifiesFourthSuit(obs,platform)&&isFourth)return cheapest(platform.suit);
  if(!isFourth)return undefined;
  // An old invitational fourth suit is now occupied by the GF agreement.
  const alternatives=obs.legalCalls.filter(c=>c.kind!=='bid'||c.strain!==platform.suit);
  const fallback=frozenChooseBid({...obs,legalCalls:alternatives},'sayc');
  return alternatives.find(c=>sameCall(c,fallback))??alternatives.find(c=>c.kind==='pass')??alternatives[0];
 }
 if(!ctx||sideOf(obs.seat)!==sideOf(ctx.opening.seat))return undefined;
 const state=fourthSuitSemantics(obs.auction,obs.seat,system);
 if(!state||!state.mustBid)return undefined;
 const all=entries(obs.auction),last=all.at(-1)!;
 const opponentBid=obs.auction.slice(ctx.ask.index+1).some(e=>sideOf(e.seat)!==sideOf(obs.seat)&&e.call.kind==='bid');
 if(opponentBid) {
  const old=frozenChooseBid(obs,'sayc');
  if(old.kind!=='pass')return old; // retain a competitive bid or penalty double
 }
 const own=all.filter(e=>e.seat===obs.seat&&e.index!==ctx.ask.index);
 const partner=all.filter(e=>e.seat===partnerOf(obs.seat)&&e.index!==ctx.ask.index);
 const minima:Record<Suit,number>={C:0,D:0,H:0,S:0};
 for(const e of partner) {
  const m=fourthSuitMeaning(obs.auction,e.index,system)??frozen.publicCallMeaningAt(obs.auction,e.index,'sayc');
  for(const s of SUITS)minima[s]=Math.max(minima[s],m.suitMinimums[s]??0);
 }
 const fit=SUITS.filter(s=>lengths[s]+minima[s]>=8).sort((a,b)=>Number(b==='S'||b==='H')-Number(a==='S'||a==='H')||lengths[b]+minima[b]-lengths[a]-minima[a])[0];
 if(fit&&['H','S'].includes(fit))return available(bid(4,fit))??cheapest(fit);
 const firstAnswer=last.index===ctx.ask.index;
 const partnerStop=partner.some(e=>e.index>ctx.ask.index&&e.call.strain==='NT');
 if(stopper(ctx.suit)||partnerStop) {
  if(firstAnswer&&hcp<15&&available(bid(2,'NT')))return bid(2,'NT');
  const nt=available(bid(3,'NT'));if(nt)return nt;
 }
 if(firstAnswer&&ctx.response.call.strain!=='NT'&&lengths[ctx.response.call.strain]>=(['H','S'].includes(ctx.response.call.strain)?3:4)) {
  const support=cheapest(ctx.response.call.strain);if(support)return support;
 }
 // Retain a truthful old answer when it respects the stronger obligation.
 const old=frozenChooseBid(obs,'sayc');
 if(old.kind==='bid'&&old.strain!=='NT') {
  const m=fourthSuitMeaning([...obs.auction,{seat:obs.seat,call:old}],obs.auction.length,system);
  if(m&&!m.artificial&&(m.suitMinimums[old.strain]??0)<=lengths[old.strain])return old;
 }
 if(fit)return available(bid(gameLevel(fit),fit))??cheapest(fit);
 const real=SUITS.filter(s=>own.some(e=>e.call.strain===s)&&lengths[s]>=5).sort((a,b)=>lengths[b]-lengths[a]);
 for(const s of real) {
  const c=cheapest(s);if(!c)continue;
  const m=fourthSuitMeaning([...obs.auction,{seat:obs.seat,call:c}],obs.auction.length,system);
  if(m&&(m.suitMinimums[s]??0)<=lengths[s])return c;
 }
 const suits=SUITS.filter(s=>lengths[s]>=4).sort((a,b)=>lengths[b]-lengths[a]);
 for(const s of [...suits,...SUITS]) {
  const c=cheapest(s);if(!c)continue;
  const m=fourthSuitMeaning([...obs.auction,{seat:obs.seat,call:c}],obs.auction.length,system)
    ??frozen.publicCallMeaningAt([...obs.auction,{seat:obs.seat,call:c}],obs.auction.length,'sayc');
  if(!m.artificial&&(m.suitMinimums[s]??0)<=lengths[s])return c;
 }
 // At an exhausted auction only legal penalty action can replace a bid.
 return available({kind:'double'})??available({kind:'redouble'}); 
}
