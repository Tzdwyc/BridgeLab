// Conservative connected-cashout proof over BOTH visible declaring hands.
// Browser-safe. No defensive layout is constructed, sampled, scored or searched.
// Fixed outside ranks plus conservative per-defender length upper bounds
// over-approximate every defensive response; only forced exhaustion lowers rank.
import {normalizePublicProofObservation,publicPlays,publicVoids} from '../../public-planning/proof-observation.mjs';
import {SEATS,SUITS,nextSeat,sideOf} from '../../public-planning/core-types.mjs';

export const CONNECTED_CASHOUT_LIMITS=Object.freeze({maxNodes:6000});
const bitCount=n=>{let k=0;while(n){n&=n-1;k++;}return k;};

/** Proves existence of a no-concession cash route BEGINNING WITH preferredId.
 * A positive result is sufficient for protecting that existing suggestion only.
 * Unknown includes real blockage, insufficient rank controls, unsupported trump
 * play and the deterministic node limit. It is never a negative contract claim.
 */
export function proveConnectedCashout(observation,preferredId){
 const started=performance.now(),o=normalizePublicProofObservation(observation);
 if(o.seat!==o.contract.declarer||![o.seat,o.contract.dummy].includes(o.actingSeat))throw new Error('Declarer controller required');
 if(!o.legalCards.some(c=>c.id===preferredId))throw new Error('Legal v364 card required');
 const need=o.contract.level+6-o.tricksWon[sideOf(o.seat)];
 const base={version:'connected-cashout-v1',status:'unknown',preferredCardId:preferredId,
  tricksNeeded:need,guaranteedCashTricks:0,witness:[],nodes:0,maxNodes:CONNECTED_CASHOUT_LIMITS.maxNodes,
  reason:'no-connected-static-ceiling-witness',elapsedMs:0,
  boundary:'NT only; two known hands; legal follows; fixed public rank ceiling until conservative defensive suit-length upper bounds force exhaustion; no hidden-card assignment or assumed discard promotion'};
 if(need<=0)return {...base,status:'goal-satisfied',reason:'contract-target-already-reached',elapsedMs:performance.now()-started};
 if(!o.dummy||o.contract.strain!=='NT')return {...base,reason:'outside-supported-nt-scope',elapsedMs:performance.now()-started};
 const seats=[o.seat,o.contract.dummy],hands=[o.hand,o.dummy.cards],seatIndex=s=>seats.indexOf(s);
 const seen=new Set([...hands.flat(),...publicPlays(o).map(p=>p.card)].map(c=>c.id));
 const ceiling=Object.fromEntries(SUITS.map(s=>[s,Math.max(1,...Array.from({length:13},(_,i)=>i+2).filter(r=>!seen.has(s+r)))]));
 base.outsideRankCeilings=ceiling;
 const masks=hands.map(h=>(1<<h.length)-1),opponents=SEATS.filter(s=>!seats.includes(s)),voids=publicVoids(o);
 const upper=opponents.map(s=>SUITS.map(suit=>(voids[s]&(1<<SUITS.indexOf(suit)))?0:
  Math.min(o.handSizes[s],Array.from({length:13},(_,i)=>suit+(i+2)).filter(id=>!seen.has(id)).length)));
 base.initialDefensiveLengthUpperBounds=Object.fromEntries(opponents.map((s,i)=>[s,Object.fromEntries(SUITS.map((u,j)=>[u,upper[i][j]]))]));
 const suitMasks=hands.map(h=>Object.fromEntries(SUITS.map(s=>[s,h.reduce((n,c,i)=>c.suit===s?n|(1<<i):n,0)])));
 const orders=hands.map(h=>h.map((_c,i)=>i).sort((a,b)=>h[b].rank-h[a].rank||SUITS.indexOf(h[a].suit)-SUITS.indexOf(h[b].suit)));
 const initialTrick=o.currentTrick.map(p=>({seat:p.seat,suit:p.card.suit,rank:p.card.rank,cardId:p.card.id,envelope:false}));
 const failed=new Set();let exhausted=false,nodes=0;
 const key=(m,b,t,turn,n,force)=>m.join(',')+'|'+b.flat().join(',')+'|'+turn+'|'+n+'|'+Number(force)+'|'+t.map(p=>p.seat+':'+p.suit+p.rank).join(',');
 const bound=(b,suit)=>b.some(v=>v[SUITS.indexOf(suit)]>0)?ceiling[suit]:1;
 function dfs(m,b,trick,turn,n,force){
  if(n<=0)return [];
  if(++nodes>CONNECTED_CASHOUT_LIMITS.maxNodes){exhausted=true;return null;}
  const k=key(m,b,trick,turn,n,force);if(failed.has(k))return null;
  const playsLeft=Math.min(...m.map((v,i)=>bitCount(v)+trick.filter(p=>p.seat===seats[i]).length));
  if(playsLeft<n){failed.add(k);return null;}
  if(trick.length===4){
   const suit=trick[0].suit,ours=trick.filter(p=>seatIndex(p.seat)>=0&&p.suit===suit).sort((a,b)=>b.rank-a.rank);
   const defensiveBound=Math.max(1,...trick.filter(p=>seatIndex(p.seat)<0&&p.suit===suit).map(p=>p.rank));
   const winner=ours[0];
   if(!winner||winner.rank<=defensiveBound){failed.add(k);return null;}
   const tail=dfs(m,b,[],winner.seat,n-1,false);
   if(tail){return [{leader:trick[0].seat,leadSuit:suit,winner:winner.seat,winningCardId:winner.cardId,
    outsideRankCeiling:ceiling[suit],defensiveRankBound:defensiveBound,
    defensiveLengthUpperBoundsAfter:b.map(x=>[...x]),
    alliedPlays:trick.filter(p=>seatIndex(p.seat)>=0).map(p=>({seat:p.seat,cardId:p.cardId})),
    certainty:'every defensive response lies below the rank envelope; exhaustion uses forced-follow length upper bounds only'},...tail];}
   if(!exhausted)failed.add(k);return null;
  }
  const idx=seatIndex(turn),lead=trick[0]?.suit;
  if(idx<0){
   if(!lead){failed.add(k);return null;}
   // This is a rank bound, not a fictitious card or hypothesized defensive hand.
   // Root currentTrick plays are already reflected in seen/handSizes and are
   // copied directly into initialTrick. They NEVER pass through this decrement.
   // Only a defender whose new turn occurs after the root loses one upper-bound
   // card in the led suit (whether following, or already void). Other suit
   // lengths/ranks are unchanged; hypothetical discards earn no promotion.
   const di=opponents.indexOf(turn),si=SUITS.indexOf(lead),rank=b[di][si]>0?ceiling[lead]:1;
   const nextBounds=b.map(x=>[...x]);nextBounds[di][si]=Math.max(0,nextBounds[di][si]-1);
   return dfs(m,nextBounds,[...trick,{seat:turn,suit:lead,rank,envelope:true}],nextSeat(turn),n,force);
  }
  const follow=lead?(m[idx]&suitMasks[idx][lead]):0,legal=follow||m[idx];
  const actionOrder=lead?[...orders[idx]].reverse():orders[idx];
  for(const i of actionOrder){
   if(!(legal&(1<<i)))continue;const c=hands[idx][i];
   if(force&&c.id!==preferredId)continue;
   if(!lead){const other=1-idx,possible=Math.max(c.rank,...hands[other].filter((d,j)=>(m[other]&(1<<j))&&d.suit===c.suit).map(d=>d.rank));
    if(possible<=bound(b,c.suit))continue;}
   const next=[...m];next[idx]&=~(1<<i);
   const result=dfs(next,b,[...trick,{seat:turn,suit:c.suit,rank:c.rank,cardId:c.id,envelope:false}],nextSeat(turn),n,false);
   if(result)return result;if(exhausted)return null;
  }
  if(!exhausted)failed.add(k);return null;
 }
 const witness=dfs(masks,upper,initialTrick,o.actingSeat,need,true);
 const result={...base,nodes,elapsedMs:performance.now()-started};
 if(witness)return {...result,status:'proven',reason:'preferred-card-begins-connected-public-cashout',guaranteedCashTricks:witness.length,witness};
 return {...result,reason:exhausted?'node-budget-exhausted':base.reason};
}
