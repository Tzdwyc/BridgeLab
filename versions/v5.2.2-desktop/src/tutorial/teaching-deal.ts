import { deck } from '../core/deal';
import type { Card, Hands, Seat } from '../core/types';
import { SEATS } from '../core/types';
const suits = ['S','H','D','C'] as const;
const ranks = '23456789TJQKA';
export function parseHolding(text: string): Card[] {
  const parts = text.split('.'); if(parts.length!==4) throw new Error('Expected S.H.D.C holding');
  return parts.flatMap((part,i)=>[...part.replaceAll('-','')].map(symbol=>{
    const rank=ranks.indexOf(symbol)+2;if(rank<2)throw new Error(`Invalid teaching rank: ${symbol}`);
    return {id:`${suits[i]}${rank}`,suit:suits[i],rank};
  }));
}
export function holding(cards: Card[]): string {
  return suits.map(suit=>cards.filter(c=>c.suit===suit).sort((a,b)=>b.rank-a.rank).map(c=>ranks[c.rank-2]).join('')||'-').join('.');
}
/** Construct a teaching-only complete 52-card board, never a research/training mother. */
export function completeTeachingHands(partials: Partial<Record<Seat,string>>): Record<Seat,string> {
 const hands=Object.fromEntries(SEATS.map(s=>[s,partials[s]?parseHolding(partials[s]!):[]])) as Hands;
 const ids=SEATS.flatMap(s=>hands[s].map(c=>c.id));
 if(new Set(ids).size!==ids.length || SEATS.some(s=>hands[s].length>13))throw new Error('Duplicate/oversized teaching hand');
 const unused=deck().filter(c=>!ids.includes(c.id));
 // Round-robin completion is deliberate and reproducible, not a random deal generator.
 while(unused.length)for(const seat of SEATS)if(hands[seat].length<13&&unused.length)hands[seat].push(unused.shift()!);
 return Object.fromEntries(SEATS.map(s=>[s,holding(hands[s])])) as Record<Seat,string>;
}
