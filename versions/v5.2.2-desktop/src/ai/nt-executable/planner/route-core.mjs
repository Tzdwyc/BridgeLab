// Local generic route helper extracted from long-suit-planner-v002.mjs.
// Public observation only. See SOURCE_TRANSFORMS.md for the complete extraction audit.
import {normalizePublicProofObservation, historyKeys, publicPlays, publicVoids} from '../../public-planning/proof-observation.mjs';
import {SEATS, SUITS, sideOf, partnerOf} from '../../public-planning/core-types.mjs';
import {trickWinner} from '../../public-planning/core-play.mjs';
export {normalizePublicProofObservation, historyKeys, publicPlays, publicVoids};
const low = (a,b) => a.rank-b.rank || SUITS.indexOf(a.suit)-SUITS.indexOf(b.suit);
const high = (a,b) => -low(a,b);
export const prefix = (a,b) => a.length <= b.length && a.every((v,i)=>v===b[i]);
export const canonical = x => JSON.stringify(x, (_k,v) => v && Object.getPrototypeOf(v)===Object.prototype
 ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
const freeze = x => {if(x && typeof x==='object' && !Object.isFrozen(x)){Object.freeze(x);Object.values(x).forEach(freeze);}return x;};
export function publicFacts(o){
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

export function candidates(o,f,prior){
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
   if(!same&&L.length<4&&!established)continue;
   // Do not build a speculative multi-loser suit or call guessed lengths facts.
   if(!same&&!established&&!publicMasters.length&&!oneMissingTop)continue;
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
   if(!same&&!established&&projectedLongWinners<2)continue;
   const outsidePublicMasters=f.team.flatMap(s=>f.hands[s]).filter(c=>c.suit!==suit&&f.master(c)).length;
   const r={suit,longSeat,shortSeat,L,S,U,entries,established,publicMasters,oneMissingTop,continuing:same,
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
 return result;
}

export function directCashCount(o,f){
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
 if(afterFollowLength>=4||r.L.every(f.master)||(r.continuing&&afterFollowLength>=1))return true;
 // Do not assume a particular future low follow or defensive discard will
 // promote the remainder. Initiating the short control must already leave a
 // publicly established tail if the compulsory long-hand follow drops <4.
 r.hardFacts.shortControlPostFollowScopeDeferred={longAlreadyPlayed,
  currentLongCards:r.L.map(c=>c.id),afterCompulsoryFollowLength:afterFollowLength,
  publiclyRankEstablished:false,minimumAutonomousEstablishmentLength:4};
 return false;
}

export function choose(o,f,r,formal){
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
   // A conditional length route must execute its planned concession too.
   // Equal-split length is a soft estimate; retained entry and target coverage
   // are resource guards, never a guarantee against adverse defender lengths.
   if(r.setupLosers===1&&r.entries.length&&r.L.length>r.expectedOutsideLength&&
      r.projectedLongWinners>=2&&r.hardFacts.softUncoveredTarget===0&&
      knownDangerThreat(o,f,r)<r.loserBudget){
    return prefer(suitLegal,'conditional-length-establishment','concede-one-target-round-with-hard-return-entry');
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

function transferSummary(p){return p?{rootPly:p.rootPly,leadSeat:p.leadSeat,leadId:p.leadId,
 receiverSeat:p.receiverSeat,receiverId:p.receiverId,suit:p.suit,sourcePlanId:p.sourcePlanId}:null;}

export function registerTransfer(o,f,r,a,planId){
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

export function reception(o,f,p){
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

