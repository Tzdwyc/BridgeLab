// Isolated v002 research copy. Frozen v001/runtime/config remain unchanged.
// Adds connected-cashout priority and named reception of its own transfers.
// Lifecycle limits: autonomous unestablished targets remain four-plus cards;
// short-control unblocking is initiated by our side, not by a defensive lead.
// Pure browser-safe policy: public observation + v3.6.4 selected card + opaque store.
// No Node APIs, full layouts, sampled layouts, DDS, seeds, board/case IDs or scores.
import {normalizePublicProofObservation, historyKeys, publicPlays, publicVoids} from '../../public-planning/proof-observation.mjs';
import {SEATS, SUITS, sideOf, partnerOf} from '../../public-planning/core-types.mjs';
import {trickWinner} from '../../public-planning/core-play.mjs';
import {proveConnectedCashout} from './legacy-connected-cashout.mjs';

const stores = new WeakMap();
const low = (a,b) => a.rank-b.rank || SUITS.indexOf(a.suit)-SUITS.indexOf(b.suit);
const high = (a,b) => -low(a,b);
const prefix = (a,b) => a.length <= b.length && a.every((v,i)=>v===b[i]);
const canonical = x => JSON.stringify(x, (_k,v) => v && Object.getPrototypeOf(v)===Object.prototype
  ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
const freeze = x => {if(x && typeof x==='object' && !Object.isFrozen(x)){Object.freeze(x);Object.values(x).forEach(freeze);}return x;};
export function createLongSuitPlanningStore(){const token=Object.freeze({});stores.set(token,{plan:null,pendingTransfer:null,accepted:new Map()});return token;}

function publicFacts(o){
 const team=[o.seat,o.contract.dummy], opponents=SEATS.filter(s=>!team.includes(s));
 const hands={[o.seat]:o.hand,[o.contract.dummy]:o.dummy.cards};
 const played=publicPlays(o), seen=new Set([...o.hand,...o.dummy.cards,...played.map(p=>p.card)].map(c=>c.id));
 const unseen=SUITS.flatMap(suit=>Array.from({length:13},(_,i)=>({id:suit+(i+2),suit,rank:i+2}))).filter(c=>!seen.has(c.id));
 const voids=publicVoids(o);
 const outside=s=>unseen.filter(c=>c.suit===s).sort(high);
 const master=c=>outside(c.suit).every(d=>d.rank<c.rank);
 const topFor=(s,seat)=>hands[seat].filter(c=>c.suit===s).sort(high);
 const trumpClear=o.contract.strain==='NT'||outside(o.contract.strain).length===0;
 const identity=canonical([o.seat,o.contract,o.vulnerability,o.auction]);
 return {team,opponents,hands,played,unseen,voids,outside,master,topFor,trumpClear,identity};
}

function externalEntries(f,longSeat,suit){
 const shortSeat=partnerOf(longSeat), entries=[];
 for(const s of SUITS){
  if(s===suit)continue;
  const a=f.topFor(s,longSeat),b=f.topFor(s,shortSeat);
  if(!a.length||!b.length)continue;
  // A transfer is certain only when the long hand's card beats every unseen
  // card and the short hand has a lower card. No finesse is an entry.
  const c=a.find(c=>f.master(c)&&b.some(d=>d.rank<c.rank));
  if(c)entries.push({cardId:c.id,suit:s,leadId:[...b].sort(low).find(d=>d.rank<c.rank).id});
 }
 return entries;
}

function protectedEntryConflict(f,r,cardId){
 // A secondary suit must not consume the only hard bridge to a separate
 // four-plus-card holding with at least two remaining high cards.
 // This is a resource conflict, not a prediction that that longer suit runs.
 for(const suit of SUITS){
  if(suit===r.suit)continue;
  for(const seat of f.team){
   const L=f.topFor(suit,seat),S=f.topFor(suit,partnerOf(seat));
   if(L.length<4||L.length<S.length+2||L.filter(c=>c.rank>=10).length<2)continue;
   const entries=externalEntries(f,seat,suit);
   if(entries.length===1&&entries[0].cardId===cardId&&!L.every(f.master))return true;
  }
 }
 return false;
}

function candidates(o,f,prior){
 const result=[];
 for(const suit of SUITS){
  if(suit===o.contract.strain)continue;
  for(const longSeat of f.team){
   const shortSeat=partnerOf(longSeat),L=f.topFor(suit,longSeat),S=f.topFor(suit,shortSeat),U=f.outside(suit);
   const same=prior?.suit===suit&&prior.longSeat===longSeat;
   if(L.length<(same?1:4)||L.length<S.length+1||(!same&&L.length+S.length<6))continue;
   const all=[...L,...S].sort(high), top=all[0];
   const missingAbove=U.filter(c=>c.rank>top.rank);
   const publicMasters=all.filter(f.master);
   const entries=externalEntries(f,longSeat,suit);
   const shortControls=S.filter(f.master),longControls=L.filter(f.master);
   // Unblocking by an overtake is deliberately outside this action family.
   // Admit a short-side control only with an actual post-cash bridge, whoever
   // happens to lead now; rank strength alone never establishes reachability.
   const shortControlHasReturn=shortControls.some(c=>S.some(d=>d.id!==c.id&&longControls.some(l=>l.rank>d.rank)));
   if(shortControls.length&&!entries.length&&!shortControlHasReturn)continue;
   const oneMissingTop=missingAbove.length===1&&top.rank>=12&&all.filter(c=>c.rank>=10).length>=3;
   const established=L.every(f.master);
   // A former long holding is not permanent authority to keep developing a
   // short, still-unestablished remainder. Established tail winners may remain.
   if(L.length<4&&!established)continue;
   // Do not build a speculative multi-loser suit or call guessed lengths facts.
   if(!established&&!publicMasters.length&&!oneMissingTop)continue;
   if(!established&&!entries.length&&S.length<=1)continue;
   const opponentMax=f.opponents.map(s=>(f.voids[s]&(1<<SUITS.indexOf(suit)))?0:Math.min(U.length,o.handSizes[s]));
   const controlRounds=publicMasters.length;
   const worstOutsideLength=Math.max(...opponentMax);
   const expectedOutsideLength=Math.ceil(U.length/Math.max(1,opponentMax.filter(n=>n>0).length));
   const nextOutside=oneMissingTop?U.filter(c=>c.id!==missingAbove[0].id)[0]?.rank??1:U[0]?.rank??1;
   const promotedControls=oneMissingTop?all.filter(c=>c.rank>nextOutside).length:0;
   const setupLosers=oneMissingTop?Math.max(1,expectedOutsideLength-promotedControls):Math.max(0,expectedOutsideLength-controlRounds);
   const loserBudget=13-(o.contract.level+6)-o.tricksWon[sideOf(f.opponents[0])];
   if(setupLosers>loserBudget)continue;
   if(setupLosers>1)continue;
   // Rank controls and residual length are separate contributions. Intermediate
   // unseen honors still defeat spots after the first master has been removed.
   const lengthTail=Math.max(0,L.length-expectedOutsideLength);
   const projectedLongWinners=Math.max(0,Math.min(L.length-setupLosers,controlRounds+promotedControls+lengthTail));
   if(!established&&projectedLongWinners<2)continue;
   const outsidePublicMasters=f.team.flatMap(s=>f.hands[s]).filter(c=>c.suit!==suit&&f.master(c)).length;
   const r={suit,longSeat,shortSeat,L,S,U,entries,established,publicMasters,oneMissingTop,
    setupLosers,projectedLongWinners,expectedOutsideLength,worstOutsideLength,loserBudget,
    hardFacts:{longCards:L.map(c=>c.id),shortCards:S.map(c=>c.id),unseenSuitCards:U.map(c=>c.id),
     publicMasterIds:publicMasters.map(c=>c.id),externalEntries:entries,opponentLengthUpperBounds:Object.fromEntries(f.opponents.map((s,i)=>[s,opponentMax[i]])),trumpClear:f.trumpClear,
     targetTricksStillNeeded:o.contract.level+6-o.tricksWon[sideOf(o.seat)],remainingLoserBudget:loserBudget,
     rankEstablished:established,blockers:S.filter(f.master).map(c=>c.id),softPromotedControls:promotedControls,softLengthTail:lengthTail,
     outsidePublicMasterCount:outsidePublicMasters,softUncoveredTarget:Math.max(0,o.contract.level+6-o.tricksWon[sideOf(o.seat)]-projectedLongWinners-outsidePublicMasters)},
    assumptions:established?[]:[`Suit length estimate ${expectedOutsideLength} is a soft assumption, not a revealed layout.`,
     'Defenders may cash other suits after winning the establishment trick.'],
    risks:established?['Side-suit entry may be lost on a later defensive return.']:
     ['Giving up the lead can defeat the contract; this policy has no all-layout guarantee.',
      'A longer-than-estimated defensive holding can require extra rounds.']};
   result.push(r);
  }
 }
 // Fixed public ranking; no candidate scores, outcomes, contract labels or RNG.
 result.sort((a,b)=>Number(b.suit===prior?.suit&&b.longSeat===prior?.longSeat)-Number(a.suit===prior?.suit&&a.longSeat===prior?.longSeat)||Number(b.established)-Number(a.established)||a.setupLosers-b.setupLosers||
  b.projectedLongWinners-a.projectedLongWinners||b.entries.length-a.entries.length||
  SUITS.indexOf(a.suit)-SUITS.indexOf(b.suit)||SEATS.indexOf(a.longSeat)-SEATS.indexOf(b.longSeat));
 return result.slice(0,2);
}

function summary(r){return {suit:r.suit,longSeat:r.longSeat,shortSeat:r.shortSeat,established:r.established,
 projectedLongWinners:r.projectedLongWinners,conditionalSetupLosers:r.setupLosers,
 hardFacts:r.hardFacts,assumptions:r.assumptions,risks:r.risks};}

function directCashCount(o,f){
 if(o.contract.strain!=='NT')return 0;
 let count=0;
 for(const suit of SUITS){
  const own=f.topFor(suit,o.actingSeat).filter(f.master),other=[...f.topFor(suit,partnerOf(o.actingSeat))].sort(low);
  for(const c of own){
   // A forced higher card in partner's hand changes the lead and can block the
   // rest; do not count beyond that forced transfer as direct cashes here.
   if(other.length&&other[0].rank>c.rank)break;
   if(other.length)other.shift();count++;
  }
 }
 return count;
}

function shortControlFitsFollowingScope(o,f,r){
 const longAlreadyPlayed=o.currentTrick.some(p=>p.seat===r.longSeat);
 const afterFollowLength=r.L.length-(longAlreadyPlayed||!r.L.length?0:1);
 if(afterFollowLength>=4||r.L.every(f.master))return true;
 // Do not assume a particular future low follow or defensive discard will
 // promote the remainder. Initiating the short control must already leave a
 // publicly established tail if the compulsory long-hand follow drops <4.
 r.hardFacts.shortControlPostFollowScopeDeferred={longAlreadyPlayed,
  currentLongCards:r.L.map(c=>c.id),afterCompulsoryFollowLength:afterFollowLength,
  publiclyRankEstablished:false,minimumAutonomousEstablishmentLength:4};
 return false;
}

function choose(o,f,r,formal){
 const legal=o.legalCards,formalCard=legal.find(c=>c.id===formal),other=partnerOf(o.actingSeat);
 const prefer=(list,kind,reason)=>{
  const blocked=list.filter(c=>protectedEntryConflict(f,r,c.id));
  if(blocked.length)r.hardFacts.protectedEntryConflictIds=[...new Set([...(r.hardFacts.protectedEntryConflictIds??[]),...blocked.map(c=>c.id)])];
  list=list.filter(c=>!blocked.includes(c));if(!list.length)return null;
  const c=list.find(c=>c.id===formal)??[...list].sort(low)[0];return {cardId:c.id,kind,reason};
 };
 const suitLegal=legal.filter(c=>c.suit===r.suit), ownLong=o.actingSeat===r.longSeat;
 const shortMasters=r.S.filter(f.master);
 const returnAfterShortControl=c=>r.entries.length||r.S.some(d=>d.id!==c.id&&r.L.some(l=>f.master(l)&&l.rank>d.rank));
 const strandedShortControls=shortMasters.length&&!r.entries.length&&r.S.every(c=>c.rank>Math.max(...r.L.map(d=>d.rank)));
 const need=o.contract.level+6-o.tricksWon[sideOf(o.seat)];
 // A conservative within-one-hand cash count is a veto, never a claim of made.
 // It prevents preserving an entry when the acting hand can simply cash out.
 r.hardFacts.actingHandUnblockedDirectCashCount=directCashCount(o,f);
 if(!o.currentTrick.length&&r.hardFacts.actingHandUnblockedDirectCashCount>=need)return {cardId:formal,kind:'contract-cash-priority',reason:'acting-hand-unblocked-public-cashes-cover-remaining-target'};
 if(!o.currentTrick.length){
  if(!ownLong&&shortMasters.length&&r.S.length<r.L.length){
   // Spend short-hand controls before the long hand's top control; lower long
   // cards follow. Exact rank within the public-master run is interchangeable.
   // Cashing the last short-side card without a later bridge strands the
   // opposite hand. A known control in the long hand is useful only if reached.
   if(!shortControlFitsFollowingScope(o,f,r))return null;
   const cashable=shortMasters.filter(returnAfterShortControl);
   if(cashable.length)return prefer(cashable,'unblock-short-honors','cash-short-hand-long-suit-control-before-transfer');
   return null;
  }
  if(ownLong&&shortMasters.length&&r.S.length<r.L.length){
   // Lead low towards a short-hand top card only if a later hard external entry
   // is retained. Otherwise merely relocating the blockage can strand winners.
   const reachable=shortMasters.filter(returnAfterShortControl);
   if(reachable.length){const maxShort=Math.max(...reachable.map(c=>c.rank));return prefer(suitLegal.filter(c=>c.rank<maxShort),'lead-to-unblock','lead-low-to-short-hand-control-with-verified-return');}
   if(strandedShortControls)return null;
  }
  if(ownLong){
   const masters=suitLegal.filter(f.master);
   if(masters.length)return prefer(masters,'cash-or-establish','continue-long-suit-public-control');
   if(r.oneMissingTop&&r.entries.length&&r.setupLosers===1){
    if(r.hardFacts.softUncoveredTarget>0)return null;
    if(knownDangerThreat(o,f,r)>=r.loserBudget)return null;
    const topRank=Math.max(...r.L.map(c=>c.rank));
    return prefer(suitLegal.filter(c=>c.rank===topRank),'knock-out-single-master','drive-out-one-missing-master-with-retained-entry');
   }
  }else{
   // Use the suit itself as the bridge whenever its low card can reach a
   // public master in the long hand. Spending an external entry now would be
   // premature: that entry may be needed after the defensive master is driven.
   const longMasters=r.L.filter(f.master);
   const direct=suitLegal.filter(c=>longMasters.some(d=>d.rank>c.rank));
   if(direct.length)return prefer(direct,'lead-to-long-control','transfer-in-long-suit-before-spending-external-entry');
   // Once the short-hand blockers are cleared, take the external transfer only
   // when the long suit is established, or when continuing its setup is needed.
   const e=r.entries.filter(e=>legal.some(c=>c.id===e.leadId));
   if(e.length&&(r.established||r.S.length===0||!shortMasters.length))return prefer(e.map(e=>legal.find(c=>c.id===e.leadId)),'use-entry','transfer-to-long-suit-with-public-master-entry');
  }
  return null;
 }
 const lead=o.currentTrick[0].card.suit;
 const currentWinner=trickWinner(o.currentTrick,o.contract.strain);
 const winnerPlay=o.currentTrick.find(p=>p.seat===currentWinner);
 const winnerIsPartner=currentWinner===other;
 // We protect current winning tricks first. Even a plan's sole entry may be
 // spent if failing to win now would hand a defender the trick.
 const guaranteedPartner=winnerIsPartner&&f.master(winnerPlay.card)&&
  (o.contract.strain==='NT'||f.trumpClear||winnerPlay.card.suit===o.contract.strain);
 if(lead===r.suit){
  if(!ownLong){
   // Defensive leads may call for a duck/hold-up to preserve the correct hand.
   // This experiment does not override that follow merely to clear a control.
   // Named transfers run earlier; guaranteed-partner low follows below remain.
   const alliedLead=f.team.includes(o.currentTrick[0].seat);
   const wins=suitLegal.filter(c=>f.master(c)&&c.rank>winnerPlay.card.rank);
   if(wins.length&&r.S.length<r.L.length&&wins.some(returnAfterShortControl)){
    // If partner already wins with a higher card, following the blocker costs
    // no trick and removes a future blockage. Otherwise win cheaply here.
    if(alliedLead&&shortControlFitsFollowingScope(o,f,r))return prefer(wins.filter(returnAfterShortControl),'unblock-short-honors','win-long-suit-round-in-short-hand-to-clear-blocker');
    if(!alliedLead)r.hardFacts.shortControlRepairDeferredOnDefensiveLead=true;
   }
   const blockers=suitLegal.filter(c=>f.master(c)&&guaranteedPartner&&c.rank<winnerPlay.card.rank);
   if(blockers.length&&r.S.length<=2)return prefer(blockers,'unblock-under-winner','release-short-control-under-guaranteed-partner-winner');
  }else if(guaranteedPartner){
   // If partner has just exhausted that suit and there is no external bridge,
   // preserving a higher long-hand card can strand the suit. Let v364 decide
   // whether to make a purposeful overtake; do not force a low follow here.
   if(!r.S.length&&!r.entries.length)return null;
   const below=suitLegal.filter(c=>c.rank<winnerPlay.card.rank);
   return prefer(below,'retain-long-controls','follow-low-under-short-hand-public-winner');
  }
 }
 if(ownLong&&r.entries.length===1&&guaranteedPartner){
  const entry=r.entries[0],entryCard=legal.find(c=>c.id===entry.cardId);
  if(entryCard&&formal===entry.cardId&&!r.established){
   const safe=legal.filter(c=>c.id!==entry.cardId&&(
    (c.suit===lead&&c.rank<winnerPlay.card.rank)||
    (c.suit!==lead&&c.suit!==r.suit&&!f.master(c)&&!r.entries.some(e=>e.cardId===c.id))));
   if(safe.length)return prefer(safe,'preserve-last-entry','partner-already-guarantees-trick-retain-only-external-entry');
  }
 }
 if(ownLong&&r.entries.some(e=>e.cardId===formal)&&r.established){
  // A return has reached the long hand's entry: use it immediately, never hold
  // it merely because the plan once designated it as reserved.
  return {cardId:formal,kind:'use-entry-now',reason:'established-long-suit-entry-is-now-available'};
 }
 return null;
}

function knownDangerThreat(o,f,r){
 if(o.contract.strain!=='NT')return 0;
 // If one defender is publicly void, all unseen cards of that suit belong to
 // the other defender. Only count top cards above BOTH known hands; guesses
 // about split honors or defender leads never become hard threat counts.
 const missing=r.U.find(c=>c.rank>Math.max(...r.L.map(c=>c.rank),...r.S.map(c=>c.rank)));
 if(!missing)return 0;
 const holders=f.opponents.filter(s=>!(f.voids[s]&(1<<SUITS.indexOf(r.suit))));
 if(holders.length!==1)return 0;
 const holder=holders[0],other=f.opponents.find(s=>s!==holder);
 let threats=0;
 for(const s of SUITS){
  if(s===r.suit||!(f.voids[other]&(1<<SUITS.indexOf(s))))continue;
  const own=[...f.topFor(s,o.seat),...f.topFor(s,o.contract.dummy)];
  const highest=Math.max(1,...own.map(c=>c.rank));
  threats+=f.outside(s).filter(c=>c.rank>highest).length;
 }
 r.hardFacts.knownDangerHand=holder;r.hardFacts.knownDangerCashThreats=threats;
 return threats;
}

function validatePrior(o,f,p){
 if(!p)return null;
 if(p.identity!==f.identity)return 'different-public-deal-identity';
 const h=historyKeys(o);
 if(!prefix(p.history,h))return 'not-public-history-successor';
 if(h.length>p.history.length&&h[p.history.length]!==`${p.expectedSeat}:${p.expectedId}`)return 'previous-own-action-not-executed';
 if(p.expectedPly!==p.history.length)return 'malformed-plan-resource-anchor';
 const added=publicPlays(o).slice(p.history.length);
 for(const seat of f.team){
  const used=new Set(added.filter(x=>x.seat===seat).map(x=>x.card.id));
  const expected=p.knownHands[seat].filter(id=>!used.has(id)).sort();
  if(canonical(expected)!==canonical(f.hands[seat].map(c=>c.id).sort()))return 'known-resource-mismatch';
 }
 const cards=[...o.hand,...o.dummy.cards];
 if(!cards.some(c=>c.suit===p.suit))return 'long-suit-resource-exhausted';
 if(!f.trumpClear)return 'outside-trump-branch';
 // Newly exposed off-suit defense is an unfamiliar public branch. Replan from
 // the observation; do not blindly continue a prior split assumption.
 if(added.some(x=>f.opponents.includes(x.seat)&&x.card.suit!==p.suit)&&
    [...o.completedTricks.map(t=>t.plays),o.currentTrick].some(g=>g[0]?.card.suit===p.suit&&g.some(x=>added.includes(x)&&x.card.suit!==p.suit)))return 'new-public-void-replan';
 return null;
}

function transferSummary(p){return p?{rootPly:p.rootPly,leadSeat:p.leadSeat,leadId:p.leadId,
 receiverSeat:p.receiverSeat,receiverId:p.receiverId,suit:p.suit,sourcePlanId:p.sourcePlanId}:null;}

function registerTransfer(o,f,r,a,planId){
 if(o.currentTrick.length||!['lead-to-long-control','lead-to-unblock','use-entry'].includes(a.kind))return null;
 const lead=o.legalCards.find(c=>c.id===a.cardId);if(!lead)return null;
 const receiverSeat=a.kind==='lead-to-unblock'?r.shortSeat:r.longSeat;
 if(receiverSeat===o.actingSeat||receiverSeat!==partnerOf(o.actingSeat))return null;
 const specified=a.kind==='use-entry'?r.entries.find(e=>e.leadId===lead.id)?.cardId:null;
 const preservesReturn=c=>a.kind!=='lead-to-unblock'||r.entries.length||
  r.S.some(d=>d.id!==c.id&&r.L.some(l=>f.master(l)&&l.rank>d.rank));
 const receiver=f.hands[receiverSeat].filter(c=>c.suit===lead.suit&&c.rank>lead.rank&&f.master(c)&&
  (!specified||c.id===specified)&&preservesReturn(c)).sort(low)[0];
 if(!receiver||!f.trumpClear)return null;
 return freeze({identity:f.identity,rootHistory:historyKeys(o),rootPly:historyKeys(o).length,
  leadSeat:o.actingSeat,leadId:lead.id,suit:lead.suit,receiverSeat,receiverId:receiver.id,
  sourcePlanId:planId,kind:a.kind,knownHands:Object.fromEntries(f.team.map(s=>[s,f.hands[s].map(c=>c.id)]))});
}

function reception(o,f,p){
 if(!p)return {status:'none'};
 const invalid=reason=>({status:'invalidated',reason,obligation:transferSummary(p)}),h=historyKeys(o);
 if(p.identity!==f.identity)return invalid('transfer-public-identity-mismatch');
 if(!prefix(p.rootHistory,h))return invalid('transfer-not-root-history-successor');
 if(h.length===p.rootPly)return {status:'awaiting-root-execution',obligation:transferSummary(p)};
 if(h[p.rootPly]!==`${p.leadSeat}:${p.leadId}`)return invalid('transfer-lead-not-executed');
 const added=publicPlays(o).slice(p.rootPly);
 for(const seat of f.team){
  const used=new Set(added.filter(x=>x.seat===seat).map(x=>x.card.id));
  if(canonical(p.knownHands[seat].filter(id=>!used.has(id)).sort())!==canonical(f.hands[seat].map(c=>c.id).sort()))return invalid('transfer-known-resource-mismatch');
 }
 if(h.length>p.rootPly+2){
  return h[p.rootPly+2]===`${p.receiverSeat}:${p.receiverId}`
   ?{status:'fulfilled-in-public-history',obligation:transferSummary(p)}:invalid('named-transfer-reception-not-executed');
 }
 if(h.length!==p.rootPly+2||o.actingSeat!==p.receiverSeat)return invalid('transfer-unexpected-controlled-turn');
 if(o.currentTrick.length!==2||o.currentTrick[0].seat!==p.leadSeat||o.currentTrick[0].card.id!==p.leadId)return invalid('transfer-current-trick-mismatch');
 const card=o.legalCards.find(c=>c.id===p.receiverId);
 if(!card||card.suit!==p.suit)return invalid('named-transfer-card-missing-or-illegal');
 if(!f.trumpClear||!f.master(card)||o.currentTrick.some(x=>f.opponents.includes(x.seat)&&x.card.suit===p.suit&&x.card.rank>=card.rank))return invalid('named-transfer-card-no-longer-guarantees-trick');
 return {status:'execute-named-reception',cardId:card.id,obligation:transferSummary(p),
  reason:'execute-named-public-master-transfer-before-generic-follow'};
}

function safeUnrelatedCashBeforeTransfer(o,f,r,a,formalId){
 // This only defers a pure short-to-long transfer. It does not veto an actual
 // short-hand blocker repair, a forced current-trick play, or a bridge suit.
 if(o.currentTrick.length||o.actingSeat!==r.shortSeat||a.cardId===formalId||
    !['lead-to-long-control','use-entry'].includes(a.kind))return null;
 const cash=o.legalCards.find(c=>c.id===formalId),lead=o.legalCards.find(c=>c.id===a.cardId);
 if(!cash||!lead||!f.trumpClear||!f.master(cash))return null;
 const bridgeSuits=new Set(r.entries.map(e=>e.suit));
 if(cash.suit===r.suit||bridgeSuits.has(cash.suit))return null;
 const partner=partnerOf(o.actingSeat),other=f.hands[partner];
 const follows=other.filter(c=>c.suit===cash.suit);
 const resourceIds=new Set([...r.L,...r.S].map(c=>c.id));
 for(const e of r.entries){resourceIds.add(e.cardId);resourceIds.add(e.leadId);}
 const safeFollows=follows.length?follows.filter(c=>c.rank<cash.rank&&!f.master(c)):other.filter(c=>
  c.suit!==o.contract.strain&&c.suit!==r.suit&&!bridgeSuits.has(c.suit)&&!f.master(c));
 const follow=safeFollows.filter(c=>!resourceIds.has(c.id)).sort(low)[0];
 if(!follow||resourceIds.has(cash.id))return null;
 // A legal lower follow (or nontrump discard) keeps THIS hand on lead. Both
 // the proposed low lead and its master reception/bridge resources survive.
 const receiverSeat=r.longSeat;
 const receptionCards=f.hands[receiverSeat].filter(c=>c.suit===lead.suit&&c.rank>lead.rank&&f.master(c));
 if(!receptionCards.length)return null;
 return {status:'defer-pure-transfer',reason:'baseline-public-cash-retains-lead-and-all-target-transfer-resources',
  cashCardId:cash.id,partnerSafeFollowId:follow.id,partnerFollowDoesNotSpendPublicMaster:true,targetSuit:r.suit,bridgeSuits:[...bridgeSuits],
  deferredLeadId:lead.id,receiverSeat,availableMasterReceptionIds:receptionCards.map(c=>c.id),
  targetResourceIdsPreserved:[...resourceIds]};
}

export function decideLongSuitPlanning(observation,v364CardId,store){
 const state=stores.get(store);if(!state)throw new Error('Create an opaque long-suit planning store first');
 const started=performance.now(),o=freeze(normalizePublicProofObservation(observation));
 if(o.seat!==o.contract.declarer||![o.seat,o.contract.dummy].includes(o.actingSeat))throw new Error('Declarer controller required');
 if(!o.legalCards.some(c=>c.id===v364CardId))throw new Error('Legal v364 selected card required');
 const key=canonical([o,v364CardId]);
 const hit=state.accepted.get(key);if(hit){state.plan=hit.plan;state.pendingTransfer=hit.pendingTransfer;return {...structuredClone(hit.result),longSuitPlanning:{...structuredClone(hit.result.longSuitPlanning),cacheHit:true}};}
 const diag={version:'long-suit-entry-v002-research',enabled:true,source:'formal',formalCardId:v364CardId,selected:v364CardId,
  override:false,reason:'outside-planning-scope',planRetained:false,planId:null,continued:false,replanned:false,
  invalidationReason:null,candidates:[],facts:{},assumptions:[],risks:[],actionKind:null,goalSatisfied:false,cacheHit:false,elapsedMs:0};
 let prior=state.plan,selected=v364CardId;
 function finish(){
  diag.selected=selected;diag.override=selected!==v364CardId;diag.elapsedMs=performance.now()-started;
  const result=freeze({cardId:selected,longSuitPlanning:diag});
  state.accepted.set(key,{result,plan:state.plan,pendingTransfer:state.pendingTransfer});return structuredClone(result);
 }
 if(o.tricksWon[sideOf(o.seat)]>=o.contract.level+6){state.plan=null;state.pendingTransfer=null;diag.reason='contract-target-already-reached';diag.goalSatisfied=true;}
 else if(!o.dummy){state.plan=null;state.pendingTransfer=null;diag.reason='dummy-not-public';}
 else{
  const f=publicFacts(o),catchAction=reception(o,f,state.pendingTransfer);
  diag.transferObligation=catchAction;
  if(catchAction.status==='invalidated'){
   state.pendingTransfer=null;state.plan=null;prior=null;diag.replanned=true;diag.invalidationReason=catchAction.reason;
  }else if(catchAction.status==='fulfilled-in-public-history')state.pendingTransfer=null;
  if(catchAction.status==='execute-named-reception'){
   selected=catchAction.cardId;state.pendingTransfer=null;
   const bad=validatePrior(o,f,prior);
   if(bad){prior=null;state.plan=null;diag.replanned=true;diag.invalidationReason=bad;}
   if(prior)state.plan=freeze({...prior,history:historyKeys(o),expectedSeat:o.actingSeat,
    expectedId:selected,expectedPly:historyKeys(o).length,
    knownHands:Object.fromEntries(f.team.map(s=>[s,f.hands[s].map(c=>c.id)]))});
   Object.assign(diag,{source:'long-suit-entry',reason:catchAction.reason,actionKind:'receive-planned-transfer',
    planRetained:Boolean(prior),continued:Boolean(prior),planId:prior?.id??null,
    facts:{transfer:catchAction.obligation,currentTrickGuaranteedByNamedPublicMaster:true},
    connectedCashout:{status:'not-searched',reason:'current-transfer-reception-has-priority'}});
   return finish();
  }
  const bad=validatePrior(o,f,prior);
  if(bad){diag.invalidationReason=bad;diag.replanned=true;prior=null;state.plan=null;}
  if(prior){
   const remaining=f.hands[prior.longSeat].filter(c=>c.suit===prior.suit);
   const rankEstablished=remaining.length>0&&remaining.every(f.master);
   if(remaining.length<4&&!rankEstablished){
    state.plan=null;state.pendingTransfer=null;
    Object.assign(diag,{reason:'unestablished-target-below-four-paused-to-v364',
     actionKind:'pause-unestablished-short-target',invalidationReason:'unestablished-target-below-four',
     facts:{targetSuit:prior.suit,longSeat:prior.longSeat,remainingLongCards:remaining.map(c=>c.id),
      rankEstablished:false,minimumAutonomousEstablishmentLength:4},
     connectedCashout:{status:'not-searched',reason:'long-suit-lifecycle-paused'}});
    return finish();
   }
  }
  const cashout=proveConnectedCashout(o,v364CardId);diag.connectedCashout=cashout;
  if(cashout.status==='proven'){
   state.plan=null;state.pendingTransfer=null;
   Object.assign(diag,{reason:'v364-begins-connected-public-contract-cashout',actionKind:'protect-connected-contract-cashout',
    facts:{connectedCashout:cashout},planRetained:false});return finish();
  }
  const enabled=f.trumpClear&&(o.completedTricks.length<8||prior);
  if(enabled){
   const routes=candidates(o,f,prior);diag.candidates=routes.map(summary);
   const matching=prior?routes.find(r=>r.suit===prior.suit&&r.longSeat===prior.longSeat):null;
   if(prior&&!matching){diag.invalidationReason='prior-route-resources-no-longer-supported';diag.replanned=true;prior=null;state.plan=null;}
   // A following/discarding turn may need no special action. Keep the active
   // target and resource anchor while accepting the baseline current-trick play.
   // Only a failed resource/branch check permits a different target source.
   const matchingAction=matching?choose(o,f,matching,v364CardId):null;
   const actions=matching?[{r:matching,a:matchingAction??{cardId:v364CardId,
    kind:'wait-for-long-suit-opportunity',reason:matching.hardFacts.shortControlPostFollowScopeDeferred
     ?'short-control-post-follow-scope-deferred-to-v364':matching.hardFacts.shortControlRepairDeferredOnDefensiveLead
      ?'defensive-lead-short-control-repair-deferred-to-v364':'continue-target-while-formal-handles-current-trick'}}]:
    o.completedTricks.length<8?routes.map(r=>({r,a:choose(o,f,r,v364CardId)})).filter(x=>x.a):[];
   if(actions.length){
    const {r,a:proposedAction}=actions[0];
    const orderingVeto=safeUnrelatedCashBeforeTransfer(o,f,r,proposedAction,v364CardId);
    const a=orderingVeto?{cardId:v364CardId,kind:'retain-safe-unrelated-cash',reason:orderingVeto.reason}:proposedAction;
    if(orderingVeto)diag.orderingVeto=orderingVeto;
    selected=a.cardId;
    if(!o.legalCards.some(c=>c.id===selected))throw new Error('Planner selected an illegal card');
    const same=prior&&prior.suit===r.suit&&prior.longSeat===r.longSeat;
    const planId=same?prior.id:`${r.suit}:${r.longSeat}:${historyKeys(o).length}`;
    state.plan=freeze({id:planId,identity:f.identity,suit:r.suit,longSeat:r.longSeat,history:historyKeys(o),
     expectedSeat:o.actingSeat,expectedId:selected,expectedPly:historyKeys(o).length,
     resourceIds:[...r.L,...r.S].map(c=>c.id),entryIds:r.entries.map(e=>e.cardId),
     knownHands:Object.fromEntries(f.team.map(s=>[s,f.hands[s].map(c=>c.id)]))});
    state.pendingTransfer=registerTransfer(o,f,r,a,planId);
    if(state.pendingTransfer)diag.transferObligation={status:'registered',obligation:transferSummary(state.pendingTransfer)};
    Object.assign(diag,{source:'long-suit-entry',reason:a.reason,planRetained:true,planId,continued:Boolean(same),
     actionKind:a.kind,facts:r.hardFacts,assumptions:r.assumptions,risks:r.risks});
   }else{state.plan=null;state.pendingTransfer=null;diag.reason=routes.some(r=>r.hardFacts.shortControlPostFollowScopeDeferred)
    ?'short-control-post-follow-scope-deferred-to-v364':routes.some(r=>r.hardFacts.shortControlRepairDeferredOnDefensiveLead)
     ?'defensive-lead-short-control-repair-deferred-to-v364':routes.length?'no-safe-route-action':'no-supported-long-suit-route';}
  }else{state.plan=null;state.pendingTransfer=null;diag.reason=f.trumpClear?'new-plan-after-trick-eight-disabled':'outside-trumps-still-live';}
 }
 return finish();
}

// V7 append-only access to THIS COPY'S public-only store. Never the actual B token.
const legacySnapshotSchema='owned-public-long-store-v1';
function assertSnapshotPublic(snapshot){
 const plain=x=>x&&Object.getPrototypeOf(x)===Object.prototype;
 const keys=(x,allowed)=>{if(!plain(x)||Object.keys(x).some(k=>!allowed.includes(k))||allowed.some(k=>!Object.hasOwn(x,k)))throw new Error('Malformed public legacy snapshot');};
 keys(snapshot,['schema','plan','pendingTransfer','accepted']);
 if(snapshot.schema!==legacySnapshotSchema||!Array.isArray(snapshot.accepted))throw new Error('Unknown public legacy snapshot schema');
 const rejectPrivate=x=>{if(!x||typeof x!=='object')return;
  if(!Array.isArray(x)&&!plain(x))throw new Error('Public snapshot must use plain JSON data');
  for(const[k,v]of Object.entries(x)){
   if(['seed','initialHands','hands','initialState','gameState','worldId','worldID','sampleId','sampleID','sampleKey'].includes(k))throw new Error('Private field in public legacy snapshot');
   if(typeof v==='function'||typeof v==='symbol'||typeof v==='bigint')throw new Error('Nonpublic snapshot value');rejectPrivate(v);
  }};
 rejectPrivate(snapshot);
 const seen=new Set();
 for(const pair of snapshot.accepted){
  if(!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=='string'||seen.has(pair[0]))throw new Error('Malformed accepted public observation');
  seen.add(pair[0]);const parsed=JSON.parse(pair[0]);
  if(!Array.isArray(parsed)||parsed.length!==2||typeof parsed[1]!=='string')throw new Error('Invalid public accepted key');
  const o=normalizePublicProofObservation(parsed[0]);
  if(canonical(o)!==canonical(parsed[0])||!o.legalCards.some(c=>c.id===parsed[1]))throw new Error('Accepted key is not a normalized public decision');
  keys(pair[1],['result','plan','pendingTransfer']);keys(pair[1].result,['cardId','longSuitPlanning']);
  if(!o.legalCards.some(c=>c.id===pair[1].result.cardId)||pair[1].result.longSuitPlanning.formalCardId!==parsed[1]||pair[1].result.longSuitPlanning.selected!==pair[1].result.cardId)throw new Error('Accepted result does not match public input');
 }
 const checkPlan=p=>{if(p===null)return;keys(p,['id','identity','suit','longSeat','history','expectedSeat','expectedId','expectedPly','resourceIds','entryIds','knownHands']);};
 const checkTransfer=p=>{if(p===null)return;keys(p,['identity','rootHistory','rootPly','leadSeat','leadId','suit','receiverSeat','receiverId','sourcePlanId','kind','knownHands']);};
 checkPlan(snapshot.plan);checkTransfer(snapshot.pendingTransfer);
 for(const[,entry]of snapshot.accepted){checkPlan(entry.plan);checkTransfer(entry.pendingTransfer);}
 if(snapshot.accepted.length&&!snapshot.accepted.some(([,entry])=>canonical([entry.plan,entry.pendingTransfer])===canonical([snapshot.plan,snapshot.pendingTransfer])))throw new Error('Public store state is not backed by an accepted public decision');
 if(!snapshot.accepted.length&&(snapshot.plan!==null||snapshot.pendingTransfer!==null))throw new Error('Unbacked public store resources');
 return snapshot;
}
export function snapshotLongSuitPlanningStore(store){
 const state=stores.get(store);if(!state)throw new Error('Unknown owned public long store');
 const snapshot=assertSnapshotPublic(structuredClone({schema:legacySnapshotSchema,plan:state.plan,pendingTransfer:state.pendingTransfer,accepted:[...state.accepted]}));
 syncLegacyCompactStore(store,true);return snapshot;
}
export function forkLongSuitPlanningStore(snapshot){
 assertSnapshotPublic(snapshot);const copy=structuredClone(snapshot),token=Object.freeze({});
 stores.set(token,{plan:copy.plan,pendingTransfer:copy.pendingTransfer,accepted:new Map(copy.accepted)});
 syncLegacyCompactStore(token,true);return token;
}
export function cloneLongSuitPlanningStore(store){return forkLongSuitPlanningStore(snapshotLongSuitPlanningStore(store));}

// V7 inspection generation 002. Metadata never participates in a policy choice.
// The unchanged selector only appends accepted rows and replaces resource refs.
// No owned object reference is exported: snapshots and compact resources are clones.
const legacyCompactStores=new WeakMap();
const legacyChainVersion='owned-public-accepted-chain-v2';
const legacyStateVersion='owned-public-long-state-v2';
function legacySemantic(value){
 if(Array.isArray(value))return value.map(legacySemantic);
 if(value&&Object.getPrototypeOf(value)===Object.prototype)return Object.fromEntries(Object.entries(value)
  .filter(([key])=>key!=='elapsedMs').map(([key,v])=>[key,legacySemantic(v)]));
 return value;
}
// Exact existing traceFingerprint algorithm: JSON.stringify(value), then UTF-16.
// Passing canonical(...) intentionally fingerprints the JSON-quoted STRING.
function legacyFingerprint(value){
 const text=JSON.stringify(value);if(text===undefined)throw new Error('Trace fingerprint requires JSON data');
 let forward=0x811c9dc5,reverse=0x811c9dc5;
 for(let i=0;i<text.length;i++){
  forward=Math.imul(forward^text.charCodeAt(i),0x01000193)>>>0;
  reverse=Math.imul(reverse^text.charCodeAt(text.length-1-i),0x01000193)>>>0;
 }
 return 'trace-fnv1a32x2-utf16:'+forward.toString(16).padStart(8,'0')+reverse.toString(16).padStart(8,'0');
}
const legacyChainSeed=()=>legacyFingerprint(canonical([legacyChainVersion,'seed']));
function legacyAppendDigest(previousDigest,index,pair){
 const entryDigest=legacyFingerprint(canonical(legacySemantic(pair)));
 return {digest:legacyFingerprint(canonical([legacyChainVersion,index,previousDigest,entryDigest])),
  tail:{index,entryDigest,previousDigest}};
}
function legacyCompactView(plan,pendingTransfer,count,digest,tail,checkpointId){
 return {checkpointId,publicState:{auditVersion:legacyStateVersion,acceptedDigestVersion:legacyChainVersion,
  plan:structuredClone(plan),pendingTransfer:structuredClone(pendingTransfer),acceptedCount:count,
  acceptedDigest:digest,acceptedTail:tail?{...tail}:null}};
}
function legacyCompactIdentity(plan,pendingTransfer,count,digest){
 return legacyFingerprint(canonical([legacyStateVersion,count,digest,legacySemantic(plan),legacySemantic(pendingTransfer)]));
}
function syncLegacyCompactStore(store,allRowsAlreadyValidated=false){
 const state=stores.get(store);if(!state)throw new Error('Unknown owned public long store');
 let meta=legacyCompactStores.get(store);
 if(!meta){meta={state,map:state.accepted,entries:[],digest:legacyChainSeed(),tail:null,
  plan:undefined,pendingTransfer:undefined,checkpointId:null};legacyCompactStores.set(store,meta);}
 if(meta.state!==state||meta.map!==state.accepted||state.accepted.size<meta.entries.length)
  throw new Error('Owned public accepted store was replaced or shrunk');
 let index=0,appended=false;
 // A fresh Map iteration checks cheap old key/value REFERENCES only. A completed
 // iterator is never retained; later appends must remain visible.
 for(const[key,value]of state.accepted){
  const prior=meta.entries[index];
  if(prior){if(prior.key!==key||prior.value!==value)throw new Error('Owned accepted row was replaced or reordered');}
  else{
   if(!allRowsAlreadyValidated)assertSnapshotPublic({schema:legacySnapshotSchema,plan:value.plan,
    pendingTransfer:value.pendingTransfer,accepted:[[key,value]]});
   const next=legacyAppendDigest(meta.digest,index+1,[key,value]);
   meta.entries.push({key,value});meta.digest=next.digest;meta.tail=next.tail;appended=true;
  }
  index++;
 }
 if(index!==meta.entries.length)throw new Error('Owned accepted row count changed during inspection');
 // Cache-hit restoration may change current resources without appending a row.
 if(appended||meta.plan!==state.plan||meta.pendingTransfer!==state.pendingTransfer||meta.checkpointId===null){
  meta.plan=state.plan;meta.pendingTransfer=state.pendingTransfer;
  meta.checkpointId=legacyCompactIdentity(state.plan,state.pendingTransfer,index,meta.digest);
 }
 return legacyCompactView(state.plan,state.pendingTransfer,index,meta.digest,meta.tail,meta.checkpointId);
}
export function inspectLongSuitPlanningStoreCompact(store){return syncLegacyCompactStore(store);}
/** Full validation/reconstruction is explicit at snapshot/fork or audit boundaries. */
export function describeLongSuitPlanningSnapshot(snapshot){
 assertSnapshotPublic(snapshot);let digest=legacyChainSeed(),tail=null,index=0;
 for(const pair of snapshot.accepted){const next=legacyAppendDigest(digest,++index,pair);digest=next.digest;tail=next.tail;}
 return legacyCompactView(snapshot.plan,snapshot.pendingTransfer,index,digest,tail,
  legacyCompactIdentity(snapshot.plan,snapshot.pendingTransfer,index,digest));
}
