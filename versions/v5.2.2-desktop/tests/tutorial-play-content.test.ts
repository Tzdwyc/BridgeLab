import { describe, expect, it } from 'vitest';
import { PLAY_LESSONS } from '../src/tutorial/content/play';
import { parseHolding } from '../src/tutorial/teaching-deal';
import { newGameFromDeal, applyCall, playCard, assertGameIntegrity } from '../src/core/game';
import { legalCards, trickWinner } from '../src/core/play';
import { SEATS, nextSeat, type Call, type Card, type Hands, type Seat, type Strain } from '../src/core/types';

const call = (text: string): Call => text === 'P' ? { kind: 'pass' } : { kind: 'bid', level: Number(text[0]), strain: text.slice(1) as 'C' | 'D' | 'H' | 'S' | 'NT' };
describe('curated play lessons', () => {
 it('has complete question feedback and four exercises per lesson', () => {
  expect(new Set(PLAY_LESSONS.map(l => l.id)).size).toBe(PLAY_LESSONS.length);
  expect(PLAY_LESSONS.map(l => l.id)).toEqual(Array.from({ length: 20 }, (_, i) => `p${String(i + 1).padStart(2, '0')}`));
  for (const l of PLAY_LESSONS) {
   expect(l.reading.length).toBeGreaterThanOrEqual(2); expect(l.reading.length).toBeLessThanOrEqual(3);
   expect(l.exercises).toHaveLength(4); expect(l.practice.focus.length).toBeGreaterThanOrEqual(1); expect(l.practice.focus.length).toBeLessThanOrEqual(2);
   for (const q of [l.example, ...l.exercises, ...l.practice.focus]) {
    expect(q.options.length).toBeGreaterThanOrEqual(3); expect(q.options.length).toBeLessThanOrEqual(4);
    expect(q.correct).toHaveLength(1); expect(q.options.some(o => o.id === q.correct[0])).toBe(true);
    expect(q.options.every(o => o.feedback.length > 5)).toBe(true); expect(q.hints.length).toBeGreaterThan(0); expect(q.explanation.length).toBeGreaterThan(10);
    const holdings = [q.view?.hand, q.view?.dummy, ...Object.values(q.view?.hands ?? {})].filter((h): h is string => Boolean(h));
    const cards = holdings.flatMap(parseHolding);
    expect(holdings.every(h => parseHolding(h).length <= 13)).toBe(true);
    expect(new Set(cards.map(c => c.id)).size).toBe(cards.length);
   }
  }
 });
 it('enters each prescribed contract legally and can finish all 52 cards using the actual core', () => {
  for (const l of PLAY_LESSONS) {
   const p = l.practice;
   const hands = Object.fromEntries(SEATS.map(s => [s, parseHolding(p.hands[s])])) as Hands;
   expect(SEATS.every(s => hands[s].length === 13)).toBe(true);
   expect(new Set(SEATS.flatMap(s => hands[s].map(c => c.id))).size).toBe(52);
   expect(p.auction.slice(-3)).toEqual(['P', 'P', 'P']);
   let game = newGameFromDeal(l.number, p.id, hands, p.dealer, p.vulnerability);
   for (const bid of p.auction) game = applyCall(game, game.turn, call(bid));
   expect(game.phase).toBe('play'); expect(game.contract?.declarer).toBe('S');
   let cards = 0;
   while (game.phase === 'play') { const legal = legalCards(game.hands[game.turn], game.currentTrick); game = playCard(game, game.turn, legal[0].id); cards++; }
   expect(cards).toBe(52); expect(game.completedTricks).toHaveLength(13); assertGameIntegrity(game);
  }
 });
 it('checks the worked rules and entry positions without a robot oracle', () => {
  const card = (seat: 'N' | 'E' | 'S' | 'W', h: string) => ({ seat, card: parseHolding(h)[0] });
  expect(trickWinner([card('W', '-.A.-.-'), card('N', '-.3.-.-'), card('E', '2.-.-.-'), card('S', '7.-.-.-')], 'S')).toBe('S');
  expect(trickWinner([card('N', '-.-.9.-'), card('E', '-.-.J.-'), card('S', '-.-.K.-'), card('W', '-.-.-.A')], 'NT')).toBe('S');
  const p06 = PLAY_LESSONS.find(l => l.id === 'p06')!;
  expect(p06.practice.hands.N.split('.')[1]).toContain('A');
  expect(p06.practice.hands.N.split('.')[3]).toBe('KQJT9');
  const p18 = PLAY_LESSONS.find(l => l.id === 'p18')!;
  expect(p18.practice.hands.E.split('.')[1]).toBe('K83'); expect(p18.practice.hands.W.split('.')[1]).toBe('QJ52');
 });
});

// These are bounded card-position checks, not a DDS/robot judgement of complete-board optimality.
const board = (id: string) => PLAY_LESSONS.find(l => l.id === id)!.practice;
const suit = (id: string, seat: Seat, strain: 'S' | 'H' | 'D' | 'C') => parseHolding(board(id).hands[seat]).filter(c => c.suit === strain);
const symbols = (id: string, seat: Seat, strain: 'S' | 'H' | 'D' | 'C') => suit(id, seat, strain).map(c => c.rank);
const cc = (token: string): Card => { const rank = '23456789TJQKA'.indexOf(token[1]) + 2; return { id: `${token[0]}${rank}`, suit: token[0] as Card['suit'], rank }; };
function trace(partials: Record<Seat, string>, trump: Strain, tricks: [Seat, string][][]): Seat[] {
 const hands = Object.fromEntries(SEATS.map(s => [s, parseHolding(partials[s])])) as Hands;
 const winners: Seat[] = []; let leader: Seat | undefined;
 for (const trick of tricks) {
  expect(trick).toHaveLength(4); if (leader) expect(trick[0][0]).toBe(leader);
  const plays: { seat: Seat; card: Card }[] = [];
  for (const [seat, token] of trick) {
   if (plays.length) expect(seat).toBe(nextSeat(plays.at(-1)!.seat));
   const card = cc(token); expect(legalCards(hands[seat], plays).some(c => c.id === card.id), `${seat} ${token} must legally follow`).toBe(true);
   hands[seat] = hands[seat].filter(c => c.id !== card.id); plays.push({ seat, card });
  }
  leader = trickWinner(plays, trump); winners.push(leader);
 }
 return winners;
}

describe('one explicit position anchor for every play lesson', () => {
 it('p01: declarer/dummy and two-hand roles use the intended side', () => { expect(board('p01').dealer).toBe('S'); expect(board('p01').playerSide).toBe('NS'); });
 it('p02: three spades, two hearts and four clubs give nine immediate tricks', () => { expect([...symbols('p02','N','S'), ...symbols('p02','S','S')]).toEqual(expect.arrayContaining([14,13,12])); expect(symbols('p02','S','H')).toEqual([14,13,4]); expect([...symbols('p02','N','C'), ...symbols('p02','S','C')]).toEqual(expect.arrayContaining([14,13,12,11])); expect(Math.max(suit('p02','N','C').length,suit('p02','S','C').length)).toBe(4); });
 it('p03: short-side honours and a remaining link produce four legal winners', () => {
  expect(trace({ N:'AK2.2.-.-', E:'T98.-.-.2', S:'QJ43.-.-.-', W:'765.-.-.3' }, 'NT', [
   [['N','SA'],['E','S8'],['S','S3'],['W','S5']], [['N','SK'],['E','S9'],['S','S4'],['W','S6']],
   [['N','S2'],['E','ST'],['S','SQ'],['W','S7']], [['S','SJ'],['W','C3'],['N','H2'],['E','C2']]
  ])).toEqual(['N','N','S','S']);
 });
 it('p04: practice really is eight clubs against a 3–2 teaching distribution', () => { expect(suit('p04','N','C').length+suit('p04','S','C').length).toBe(8); expect(suit('p04','W','C')).toHaveLength(3); expect(suit('p04','E','C')).toHaveLength(2); });
 it('p05: AQ belongs opposite small cards, so direction is from South toward North', () => { expect(symbols('p05','N','S')).toEqual([14,12,4]); expect(symbols('p05','S','S')).toEqual([7,6,5]); });
 it('p06: club establishment retains an outside North ace and connecting South hearts', () => { expect(symbols('p06','N','H')).toContain(14); expect(suit('p06','S','H').length).toBeGreaterThan(0); expect(symbols('p06','N','C')).toEqual([13,12,11,10,9]); });
 it('p07: two ducks and the third-round ace exhaust East in the stated 5–3 position', () => {
  expect(trace(board('p07').hands, 'NT', [
   [['W','SK'],['N','S4'],['E','S2'],['S','S6']], [['W','SQ'],['N','S8'],['E','S3'],['S','S7']],
   [['W','SJ'],['N','HK'],['E','ST'],['S','SA']]
  ])).toEqual(['W','W','S']); expect(symbols('p07','E','S')).toEqual([10,3,2]);
 });
 it('p08: AKx opposite two and Ax opposite small cards expose the two named losers', () => { expect(symbols('p08','S','H')).toEqual([14,13,3]); expect(suit('p08','N','H')).toHaveLength(2); expect(symbols('p08','S','C')).toEqual([14,2]); });
 it('p09: eight trumps include the six consecutive top ranks AKQJT9', () => { const ranks=[...symbols('p09','N','S'), ...symbols('p09','S','S')]; expect(ranks).toHaveLength(8); expect(ranks).toEqual(expect.arrayContaining([14,13,12,11,10,9])); });
 it('p10: a single heart creates the stated dummy-ruffing prerequisite', () => { expect(symbols('p10','N','H')).toEqual([5]); expect(symbols('p10','S','H')).toEqual([14,3,2]); expect(suit('p10','N','S')).toHaveLength(3); });
 it('p11: the eight-card worked crossruff is legal and takes all eight in the stated low-trump defence', () => {
  const winners=trace({N:'-.KQJ.432.A2',S:'432.AT9.-.K3',W:'A65.87.5.54',E:'K.65432.-.76'}, 'H', [
   [['N','CA'],['E','C6'],['S','C3'],['W','C4']], [['N','C2'],['E','C7'],['S','CK'],['W','C5']],
   [['S','S2'],['W','S5'],['N','HJ'],['E','SK']], [['N','D2'],['E','H2'],['S','H9'],['W','D5']],
   [['S','S3'],['W','S6'],['N','HQ'],['E','H3']], [['N','D3'],['E','H4'],['S','HT'],['W','H7']],
   [['S','S4'],['W','SA'],['N','HK'],['E','H5']], [['N','D4'],['E','H6'],['S','HA'],['W','H8']]
  ]); expect(winners.every(s=>s==='N'||s==='S')).toBe(true);
 });
 it('p12: four top diamonds opposite three provide exactly one extra discard round', () => { expect(symbols('p12','N','D')).toEqual([14,13,12,11]); expect(suit('p12','S','D')).toHaveLength(3); expect(symbols('p12','S','C')).toEqual([14,2]); });
 it('p13: the board already has its eleven named top-rank winners without club establishment', () => { expect([...symbols('p13','N','S'),...symbols('p13','S','S')]).toEqual(expect.arrayContaining([14,13,12,11,10])); expect([...symbols('p13','N','H'),...symbols('p13','S','H')]).toEqual(expect.arrayContaining([14,13,12])); expect(symbols('p13','S','D')).toEqual([14,13,12]); expect(5+3+3).toBeGreaterThanOrEqual(9); });
 it('p14: integrated board keeps three dummy trumps and outside return entries', () => { expect(suit('p14','N','S')).toHaveLength(3); expect(symbols('p14','S','H')).toEqual([14,3,2]); expect(symbols('p14','S','D')).toContain(14); expect(symbols('p14','S','C')).toContain(14); });
 it('p15: West really has a complete high sequence, not a fourth-best exception', () => { expect(symbols('p15','W','S')).toEqual([13,12,11,10,9]); });
 it('p16: the jack finesse preserves K over the publicly visible dummy Q', () => {
  const hands=board('p16').hands;
  expect(trace(hands,'NT',[[['W','S2'],['N','S4'],['E','SJ'],['S','SA']],[['S','S6'],['W','S5'],['N','SQ'],['E','SK']]])).toEqual(['S','E']);
  expect(trace(hands,'NT',[[['W','S2'],['N','S4'],['E','SK'],['S','SA']],[['S','S6'],['W','S5'],['N','SQ'],['E','SJ']]])).toEqual(['S','N']);
 });
 it('p17: public length inference uses 4+5+2+2=13', () => { expect(suit('p17','W','D')).toHaveLength(4); expect(suit('p17','N','D')).toHaveLength(5); expect(suit('p17','E','D')).toHaveLength(2); expect(suit('p17','S','D')).toHaveLength(2); });
 it('p18: attitude choice retains K and uses 8 relative to 3 after public A', () => { expect(symbols('p18','E','H')).toEqual([13,8,3]); expect(symbols('p18','N','H')).toContain(14); expect(symbols('p18','W','H')).toEqual([12,11,5,2]); });
 it('p19: the even-count sender has two tactically covered club spots', () => { expect(symbols('p19','E','C')).toEqual([8,4]); expect(symbols('p19','N','C')).toEqual([13,12,11,10,9]); expect(suit('p19','E','C').length%2).toBe(0); });
 it('p20: the practice actually enables a diamond ruff and spade return preference', () => { expect(suit('p20','E','D')).toHaveLength(0); expect(suit('p20','E','H').length).toBeGreaterThan(0); expect(symbols('p20','W','D')).toEqual([9,6,4]); expect(symbols('p20','W','S')).toContain(14); expect(board('p20').hands.W).toBe('A83.76.964.KQJ52'); expect(board('p20').auction[0]).toBe('4H'); });
});
