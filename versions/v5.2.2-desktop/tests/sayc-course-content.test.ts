import { describe, expect, it } from 'vitest';
import { SAYC_LESSONS } from '../src/tutorial/content/sayc';
import { parseHolding, completeTeachingHands } from '../src/tutorial/teaching-deal';
import { auctionStatus, finalContract, legalCalls, sameCall } from '../src/core/auction';
import { nextSeat, SEATS, sideOf, type AuctionEntry, type Call, type Seat, type Strain } from '../src/core/types';

function call(text: string): Call {
  if (text === 'P') return { kind: 'pass' };
  if (text === 'X') return { kind: 'double' };
  if (text === 'XX') return { kind: 'redouble' };
  const match = /^([1-7])(C|D|H|S|NT)$/.exec(text);
  if (!match) throw new Error(`Invalid course call ${text}`);
  return { kind: 'bid', level: Number(match[1]), strain: match[2] as Strain };
}
const hcp = (holding: string) => parseHolding(holding).reduce((n, c) => n + Math.max(c.rank - 10, 0), 0);
const length = (holding: string, suit: string) => parseHolding(holding).filter(c => c.suit === suit).length;
const get = (id: string) => SAYC_LESSONS.find(l => l.id === id)!;

describe('authored SAYC course content', () => {
  it('contains the approved 20-lesson sequence and complete question feedback', () => {
    expect(SAYC_LESSONS.map(l => l.id)).toEqual(Array.from({ length: 20 }, (_, i) => `b${String(i + 1).padStart(2, '0')}`));
    const ids: string[] = [];
    const correctPositions: number[] = [];
    for (const [i, lesson] of SAYC_LESSONS.entries()) {
      expect(lesson.number).toBe(i + 1); expect(lesson.course).toBe('bidding');
      expect(lesson.goal.length).toBeGreaterThan(10);
      expect(lesson.reading.length).toBeGreaterThanOrEqual(2); expect(lesson.reading.length).toBeLessThanOrEqual(3);
      expect(lesson.exercises).toHaveLength(4); expect(lesson.summary.length).toBeGreaterThanOrEqual(2);
      expect(lesson.sourceIds.length).toBeGreaterThan(0);
      expect(lesson.practice.focus.length).toBeGreaterThanOrEqual(1); expect(lesson.practice.focus.length).toBeLessThanOrEqual(2);
      expect(lesson.practice.lessonPoint.length).toBeGreaterThan(10);
      for (const question of [lesson.example, ...lesson.exercises, ...lesson.practice.focus]) {
        ids.push(question.id);
        expect(question.options.length).toBeGreaterThanOrEqual(3); expect(question.options.length).toBeLessThanOrEqual(4);
        expect(new Set(question.options.map(o => o.id)).size).toBe(question.options.length);
        expect(question.correct.length).toBeGreaterThan(0);
        for (const answer of question.correct) expect(question.options.some(o => o.id === answer)).toBe(true);
        for (const option of question.options) { expect(option.label.length).toBeGreaterThan(0); expect(option.feedback.length).toBeGreaterThan(6); }
        expect(question.hints.some(h => h.length > 5)).toBe(true); expect(question.explanation.length).toBeGreaterThan(10);
        correctPositions.push(question.options.findIndex(o => question.correct.includes(o.id)));
        for (const text of [question.view?.hand, question.view?.dummy, ...Object.values(question.view?.hands ?? {})].filter(Boolean) as string[]) {
          const cards = parseHolding(text); expect(cards).toHaveLength(13); expect(new Set(cards.map(c => c.id)).size).toBe(13);
        }
      }
    }
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(correctPositions).size).toBeGreaterThan(1);
  });

  it('has 52 unique cards and a legal completed auction for every practice', () => {
    for (const { id, practice } of SAYC_LESSONS) {
      const cards = SEATS.flatMap(seat => {
        const hand = parseHolding(practice.hands[seat]); expect(hand, `${id} ${seat}`).toHaveLength(13); return hand;
      });
      expect(new Set(cards.map(c => c.id)).size, id).toBe(52);
      expect(cards.every(c => c.rank >= 2 && c.rank <= 14), id).toBe(true);
      expect(practice.auction.slice(-3), id).toEqual(['P', 'P', 'P']);
      const auction: AuctionEntry[] = []; let seat: Seat = practice.dealer;
      for (const text of practice.auction) {
        const next = call(text);
        expect(legalCalls(auction, seat).some(c => sameCall(c, next)), `${id} ${seat} ${text}`).toBe(true);
        auction.push({ seat, call: next }); seat = nextSeat(seat);
      }
      expect(auctionStatus(auction).ended, id).toBe(true);
      const contract = finalContract(auction); expect(contract, id).not.toBeNull();
      expect(sideOf(contract!.declarer), id).toBe(practice.playerSide);
    }
  });

  it('preserves the specified teaching hands and verifies the points used in explanations', () => {
    const expected: Record<string, Partial<Record<Seat, number>>> = {
      b01: { N: 16, S: 5 }, b02: { N: 16, S: 5 }, b03: { N: 13, S: 9 }, b04: { N: 13, S: 16 },
      b05: { N: 13, S: 9 }, b06: { N: 13, S: 10 }, b07: { N: 13, S: 10 }, b08: { N: 14, S: 8 },
      b09: { N: 16, S: 13 }, b10: { N: 16, S: 11 }, b11: { N: 17, S: 8 }, b12: { N: 23, S: 6 },
      b13: { N: 10, S: 17 }, b14: { N: 6, S: 9 }, b15: { N: 13, E: 16, W: 11 },
      b16: { N: 13, E: 16, W: 6 }, b17: { N: 14, E: 11, S: 7 }, b18: { N: 14, E: 10, W: 7 },
      b19: { N: 18, S: 18 }, b20: { N: 23, S: 4 },
    };
    for (const [id, seats] of Object.entries(expected)) for (const [seat, points] of Object.entries(seats)) expect(hcp(get(id).practice.hands[seat as Seat]), `${id} ${seat}`).toBe(points);
    const oneNtExercise = get('b03').exercises[1];
    expect(hcp(oneNtExercise.view!.hand!)).toBe(15); expect(oneNtExercise.prompt).toContain('15 HCP');
    const known = { N: 'AKJ4.AK3.KQ5.K84', S: 'Q76.982.A964.653' };
    const completed = completeTeachingHands(known); expect(completed.N).toBe(known.N); expect(completed.S).toBe(known.S);
    expect(length(get('b10').practice.hands.N, 'H')).toBe(4); expect(length(get('b10').practice.hands.S, 'H')).toBe(4);
    expect(length(get('b11').practice.hands.S, 'S')).toBe(5);
    expect(length(get('b13').practice.hands.N, 'S')).toBe(6);
    expect(length(get('b14').practice.hands.N, 'D')).toBe(7);
    expect(length(get('b16').practice.hands.E, 'S')).toBe(1);
    for (const seat of ['N', 'S'] as Seat[]) expect(length(get('b17').practice.hands[seat], 'H')).toBe(4);
    for (const suit of ['H', 'S']) expect(length(get('b18').practice.hands.E, suit)).toBe(5);
    expect(parseHolding(get('b19').practice.hands.N).filter(c => c.rank === 14)).toHaveLength(2);
    for (const seat of ['N', 'S'] as Seat[]) expect(length(get('b20').practice.hands[seat], 'S')).toBe(4);
  });
});
