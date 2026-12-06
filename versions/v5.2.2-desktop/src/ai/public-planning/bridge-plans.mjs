import {SEATS,SUITS,nextSeat,partnerOf,sideOf} from './core-types.mjs';
const plays=o=>[...o.completedTricks.flatMap(t=>t.plays),...o.currentTrick];
const history=o=>plays(o).map(p=>p.seat+':'+p.card.id);
const low=(a,b)=>a.rank-b.rank||SUITS.indexOf(a.suit)-SUITS.indexOf(b.suit);
const high=(a,b)=>b.rank-a.rank||SUITS.indexOf(a.suit)-SUITS.indexOf(b.suit);
const identity=o=>JSON.stringify([o.seat,o.contract,o.vulnerability,o.auction]);
function facts(o){
 const known=[...o.hand,...(o.dummy?.cards??[])],seen=new Set([...known,...plays(o).map(p=>p.card)].map(c=>c.id));
 const unseen=SUITS.flatMap(suit=>Array.from({length:13},(_,i)=>({suit,rank:i+2,id:suit+(i+2)}))).filter(c=>!seen.has(c.id));
 const voids=Object.fromEntries(SEATS.map(s=>[s,new Set()]));
 for(const group of [...o.completedTricks.map(t=>t.plays),o.currentTrick])for(const p of group)if(p.card.suit!==group[0].card.suit)voids[p.seat].add(group[0].card.suit);
 const hands={[o.seat]:o.hand,...(o.dummy?{[o.dummy.seat]:o.dummy.cards}:{})};
 return{known,unseen,voids,hands};
}
const summary=p=>({kind:p.kind,holder:p.holder,guardSeat:p.guardSeat,cashSeat:p.cashSeat,trump:p.trump,
 lead:p.leadId,entry:p.entryId,cash:p.cashId,guard:p.guardId,evidence:p.evidence,
 certainty:'conditional-until-transfer-wins-and-holder-last-side-card-is-gone'});

/** A generic trump endplay. The entry-suit choice uses public discard evidence
 * only as a soft ranking; it never asserts where the last nontrump actually is. */
export function proposePlan(o,formalCardId){
 if(!o.dummy||o.seat!==o.contract.declarer||o.contract.strain==='NT'||o.currentTrick.length||o.legalCards.length<2)return null;
 const own=sideOf(o.seat),needed=o.contract.level+6-o.tricksWon[own];
 if(needed!==2)return null;
 const f=facts(o),trump=o.contract.strain,team=[o.seat,o.dummy.seat],opponents=SEATS.filter(s=>!team.includes(s));
 const ownTrumps=f.known.filter(c=>c.suit===trump),outsideTrumps=f.unseen.filter(c=>c.suit===trump).sort(high);
 if(ownTrumps.length!==1||outsideTrumps.length<2)return null;
 const guard=ownTrumps[0],guardSeat=team.find(s=>f.hands[s].some(c=>c.id===guard.id)),cashSeat=partnerOf(guardSeat);
 if(o.actingSeat!==guardSeat||!f.hands[cashSeat]||f.hands[guardSeat].length<3)return null;
 if(!(outsideTrumps[0].rank>guard.rank&&outsideTrumps.slice(1).every(c=>c.rank<guard.rank)))return null;
 const other=opponents.find(s=>f.voids[s].has(trump)),holder=opponents.find(s=>s!==other);
 if(!other||!holder||f.voids[holder].has(trump)||o.handSizes[holder]!==outsideTrumps.length+1)return null;
 if(nextSeat(cashSeat)!==holder||nextSeat(holder)!==guardSeat)return null;
 const nontrumps=f.unseen.filter(c=>c.suit!==trump);
 const holderCards=nontrumps.filter(c=>!f.voids[holder].has(c.suit)&&nontrumps.every(d=>d.id===c.id||!f.voids[other].has(d.suit)));
 if(!holderCards.length)return null;
 const cashes=f.hands[cashSeat].filter(c=>c.suit!==trump&&f.hands[guardSeat].every(d=>d.suit!==c.suit)&&f.unseen.every(d=>d.suit!==c.suit)).sort(high);
 const alternatives=[];
 for(const cash of cashes)for(const suit of SUITS){
  if(suit===trump||suit===cash.suit||f.voids[holder].has(suit))continue;
  const possible=holderCards.filter(c=>c.suit===suit);if(!possible.length)continue;
  const entry=f.hands[cashSeat].filter(c=>c.suit===suit).sort(high)[0];if(!entry)continue;
  if(f.unseen.some(c=>c.suit===suit&&c.rank>entry.rank))continue;
  const leads=f.hands[guardSeat].filter(c=>c.suit===suit&&c.rank<entry.rank).sort(low);if(!leads.length)continue;
  const recentDiscard=[...o.completedTricks].reverse().flatMap(t=>t.plays.filter(p=>p.seat===holder&&p.card.suit!==t.plays[0].card.suit&&p.card.suit===suit))[0]?.card;
  const retainedHigher=recentDiscard?possible.filter(c=>c.rank>recentDiscard.rank).length:0;
  alternatives.push({suit,cash,entry,lead:leads.find(c=>c.id===formalCardId)??leads[0],possible,retainedHigher,recentDiscard:recentDiscard?.id??null});
 }
 if(!alternatives.length)return null;
 alternatives.sort((a,b)=>b.retainedHigher-a.retainedHigher||b.possible.length-a.possible.length||
  Number(b.lead.id===formalCardId)-Number(a.lead.id===formalCardId)||SUITS.indexOf(a.suit)-SUITS.indexOf(b.suit)||low(a.lead,b.lead));
 const best=alternatives[0],tied=alternatives.filter(x=>x.retainedHigher===best.retainedHigher&&x.possible.length===best.possible.length);
 if(best.lead.id!==formalCardId&&(!best.retainedHigher||(tied.length>1&&!tied.some(x=>x.lead.id===formalCardId))))return null;
 const a=alternatives[0],rootHistory=history(o);
 const plan={version:1,kind:'single-side-card-trump-endplay',controller:o.seat,identity:identity(o),rootPly:rootHistory.length,rootCompleted:o.completedTricks.length,
  rootHistory,target:o.contract.level+6,guardSeat,cashSeat,holder,other,trump,guardId:guard.id,guardRank:guard.rank,
  leadId:a.lead.id,entrySuit:a.suit,entryId:a.entry.id,cashId:a.cash.id,cashSuit:a.cash.suit,
  evidence:{holderRemaining:o.handSizes[holder],knownOutsideTrumps:outsideTrumps.map(c=>c.id),possibleLastSideCards:holderCards.map(c=>c.id),
   selectedPossibleLastCards:a.possible.map(c=>c.id),recentDiscard:a.recentDiscard,retainedHigher:a.retainedHigher,
   ranking:'soft public discard-retention support, then count of compatible last-side cards; no calibrated probability',
   alternatives:alternatives.map(x=>({suit:x.suit,possible:x.possible.map(c=>c.id),retainedHigher:x.retainedHigher,recentDiscard:x.recentDiscard}))}};
 return{cardId:a.lead.id,plan,reason:'conditional-trump-endplay-entry',details:summary(plan)};
}

/** Continuation is conditional on observed events, not on a guessed hidden hand. */
export function followPlan(o,p){
 const no=reason=>({valid:false,reason});
 if(!p||p.version!==1||p.kind!=='single-side-card-trump-endplay'||o.seat!==p.controller||identity(o)!==p.identity)return no('plan-identity');
 const h=history(o);if(h.length<p.rootHistory.length||p.rootHistory.some((v,i)=>h[i]!==v))return no('not-public-successor');
 if(o.tricksWon[sideOf(o.seat)]>=p.target)return{valid:true,goalSatisfied:true,cardId:null,reason:'contract-target-already-reached'};
 const choose=(id,reason)=>o.legalCards.some(c=>c.id===id)?{valid:true,cardId:id,plan:p,reason,details:summary(p)}:no('required-action-not-legal');
 if(h.length===p.rootPly)return choose(p.leadId,'conditional-trump-endplay-entry');
 const root=o.completedTricks[p.rootCompleted]?.plays??(o.completedTricks.length===p.rootCompleted?o.currentTrick:[]);
 if(root[0]?.seat!==p.guardSeat||root[0]?.card.id!==p.leadId)return no('entry-lead-not-executed');
 if(o.completedTricks.length===p.rootCompleted){
  if(o.actingSeat!==p.cashSeat)return no('unexpected-transfer-controller');
  return choose(p.entryId,'overtake-to-required-hand');
 }
 const entry=o.completedTricks[p.rootCompleted],holderPlay=entry.plays.find(x=>x.seat===p.holder);
 if(entry.winner!==p.cashSeat||holderPlay.card.suit===p.trump||!entry.plays.some(x=>x.seat===p.cashSeat&&x.card.id===p.entryId))return no('transfer-condition-not-met-replan-from-new-public-state');
 const f=facts(o),guard=f.hands[p.guardSeat]?.find(c=>c.id===p.guardId);
 if(!guard){
  const inWinningTrick=o.currentTrick.some(x=>x.seat===p.guardSeat&&x.card.id===p.guardId)&&o.currentTrick[0]?.card.suit===p.trump&&
   f.voids[p.other].has(p.trump)&&f.unseen.filter(c=>c.suit===p.trump).every(c=>c.rank<p.guardRank);
  const discard=inWinningTrick?o.legalCards.filter(c=>c.suit!==p.trump).sort(low)[0]:null;
  return discard?choose(discard.id,'complete-public-winning-trick'):no('guard-trump-not-retained');
 }
 const leftTrumps=f.unseen.filter(c=>c.suit===p.trump);
 if(!f.voids[p.other].has(p.trump)||o.handSizes[p.holder]!==leftTrumps.length||leftTrumps.some(c=>f.voids[p.holder].has(c.suit)))return no('holder-no-longer-publicly-pure-trumps');
 if(o.completedTricks.length===p.rootCompleted+1){
  if(!o.currentTrick.length){if(o.actingSeat!==p.cashSeat)return no('wrong-cash-leader');return choose(p.cashId,'force-pure-trump-holder-to-ruff');}
  if(o.currentTrick[0].seat!==p.cashSeat||o.currentTrick[0].card.id!==p.cashId)return no('forcing-card-not-executed');
  const ruff=o.currentTrick.find(x=>x.seat===p.holder);if(!ruff||ruff.card.suit!==p.trump)return no('holder-did-not-ruff');
  if(o.actingSeat!==p.guardSeat)return no('unexpected-ruff-controller');
  if(ruff.card.rank<guard.rank)return choose(guard.id,'overruff-for-contract');
  const discard=o.legalCards.filter(c=>c.suit!==p.trump).sort(low)[0];
  return discard?choose(discard.id,'retain-guard-after-high-ruff'):no('no-discard-to-retain-guard');
 }
 const forcing=o.completedTricks[p.rootCompleted+1];
 if(forcing?.leader!==p.cashSeat||forcing.plays[0].card.id!==p.cashId)return no('forcing-trick-not-executed');
 if(forcing.winner!==p.holder)return no('unexpected-forcing-winner');
 const used=forcing.plays.find(x=>x.seat===p.holder)?.card;
 if(!used||used.suit!==p.trump||used.rank<=p.guardRank||leftTrumps.some(c=>c.rank>=p.guardRank))return no('guard-not-publicly-promoted');
 if(o.currentTrick[0]?.seat!==p.holder||o.currentTrick[0]?.card.suit!==p.trump)return no('forced-trump-return-not-observed');
 if(o.actingSeat===p.guardSeat)return choose(p.guardId,'take-forced-trump-return');
 const safe=o.legalCards.filter(c=>c.suit!==p.trump).sort(low)[0];
 return safe?choose(safe.id,'complete-public-winning-trick'):no('cannot-complete-trump-return');
}
