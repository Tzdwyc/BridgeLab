import { SEATS, SUITS, STRAINS, nextSeat, partnerOf, sideOf } from "./core-types.mjs";
import { legalCards, trickWinner } from "./core-play.mjs";
const fail = (why) => { throw new Error(`Public proof observation: ${why}`); };
function obj(v, required, optional = []) {
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype)
        fail('plain object required');
    const o = v;
    if (required.some(k => !Object.hasOwn(o, k)) || Object.keys(o).some(k => !required.includes(k) && !optional.includes(k)))
        fail('unexpected or missing field');
    return o;
}
const int = (v, a, b) => { if (!Number.isInteger(v) || v < a || v > b)
    fail('integer range'); };
const seat = (v) => { if (!SEATS.includes(v))
    fail('seat'); };
const suit = (v) => { if (!SUITS.includes(v))
    fail('suit'); };
export const cardOrder = (a, b) => SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit) || a.rank - b.rank;
export const cardIds = (v) => [...v].sort(cardOrder).map(c => c.id).join(',');
function cards(v) {
    if (!Array.isArray(v) || v.length > 13)
        fail('cards');
    for (const c of v) {
        obj(c, ['id', 'suit', 'rank']);
        suit(c.suit);
        int(c.rank, 2, 14);
        if (c.id !== `${c.suit}${c.rank}`)
            fail('card identity');
    }
    const list = v;
    if (new Set(list.map(c => c.id)).size !== list.length)
        fail('duplicate cards');
}
export const publicPlays = (o) => [...o.completedTricks.flatMap(t => t.plays), ...o.currentTrick];
export const historyKeys = (o) => publicPlays(o).map(p => `${p.seat}:${p.card.id}`);
export function publicVoids(o) {
    const masks = { N: 0, E: 0, S: 0, W: 0 };
    for (const plays of [...o.completedTricks.map(t => t.plays), o.currentTrick]) {
        for (const p of plays) {
            if (masks[p.seat] & (1 << SUITS.indexOf(p.card.suit)))
                fail('play contradicts earlier void');
            if (p.card.suit !== plays[0].card.suit)
                masks[p.seat] |= 1 << SUITS.indexOf(plays[0].card.suit);
        }
    }
    return masks;
}
/** A single board identifier may enter only here and is discarded. Seeds,
 * case IDs, hidden hands, policy values, and all other extra fields fail closed. */
export function normalizePublicProofObservation(value) {
    const keys = ['seat', 'actingSeat', 'vulnerability', 'auction', 'hand', 'phase', 'contract', 'actingHand', 'legalCards', 'dummy', 'currentTrick', 'completedTricks', 'handSizes', 'tricksWon'];
    const raw = obj(value, keys, ['board', 'carding']);
    if (Object.hasOwn(raw, 'board'))
        int(raw.board, 0, Number.MAX_SAFE_INTEGER);
    const { board: _board, ...rest } = raw;
    const o = rest;
    seat(o.seat);
    seat(o.actingSeat);
    if (o.phase !== 'play' || !['None', 'NS', 'EW', 'Both'].includes(o.vulnerability))
        fail('phase or vulnerability');
    obj(o.contract, ['level', 'strain', 'doubled', 'declarer', 'dummy', 'leader']);
    int(o.contract.level, 1, 7);
    int(o.contract.doubled, 0, 2);
    if (!STRAINS.includes(o.contract.strain))
        fail('strain');
    [o.contract.declarer, o.contract.dummy, o.contract.leader].forEach(seat);
    if (o.contract.dummy !== partnerOf(o.contract.declarer) || o.contract.leader !== nextSeat(o.contract.declarer))
        fail('contract roles');
    cards(o.hand);
    cards(o.actingHand);
    cards(o.legalCards);
    if (o.dummy !== null) {
        obj(o.dummy, ['seat', 'cards']);
        seat(o.dummy.seat);
        cards(o.dummy.cards);
        if (o.dummy.seat !== o.contract.dummy)
            fail('dummy role');
    }
    if (sideOf(o.seat) === sideOf(o.contract.declarer)) {
        if (o.seat !== o.contract.declarer || ![o.contract.declarer, o.contract.dummy].includes(o.actingSeat))
            fail('declarer controller');
    }
    else if (o.seat !== o.actingSeat)
        fail('defender controller');
    const acting = o.actingSeat === o.seat ? o.hand : o.dummy?.cards;
    if (!acting || cardIds(acting) !== cardIds(o.actingHand))
        fail('acting hand');
    if (!Array.isArray(o.auction) || o.auction.length > 512)
        fail('auction');
    for (const e of o.auction) {
        obj(e, ['seat', 'call']);
        seat(e.seat);
        obj(e.call, e.call?.kind === 'bid' ? ['kind', 'level', 'strain'] : ['kind']);
        if (!['pass', 'double', 'redouble', 'bid'].includes(e.call.kind))
            fail('call');
        if (e.call.kind === 'bid') {
            int(e.call.level, 1, 7);
            if (!STRAINS.includes(e.call.strain))
                fail('bid strain');
        }
    }
    if (!Array.isArray(o.completedTricks) || o.completedTricks.length > 12 || !Array.isArray(o.currentTrick) || o.currentTrick.length > 3)
        fail('trick arrays');
    let leader = o.contract.leader;
    const won = { NS: 0, EW: 0 };
    const checkPlays = (plays) => {
        for (let i = 0; i < plays.length; i++) {
            const p = plays[i];
            obj(p, ['seat', 'card']);
            seat(p.seat);
            cards([p.card]);
            if (p.seat !== (i ? nextSeat(plays[i - 1].seat) : leader))
                fail('play order');
        }
    };
    for (const t of o.completedTricks) {
        obj(t, ['leader', 'plays', 'winner']);
        seat(t.leader);
        seat(t.winner);
        if (!Array.isArray(t.plays) || t.plays.length !== 4 || t.leader !== leader)
            fail('completed trick');
        checkPlays(t.plays);
        if (trickWinner(t.plays, o.contract.strain) !== t.winner)
            fail('winner');
        won[sideOf(t.winner)]++;
        leader = t.winner;
    }
    checkPlays(o.currentTrick);
    if (o.actingSeat !== (o.currentTrick.length ? nextSeat(o.currentTrick.at(-1).seat) : leader))
        fail('turn');
    obj(o.handSizes, [...SEATS]);
    obj(o.tricksWon, ['NS', 'EW']);
    const plays = publicPlays(o);
    for (const s of SEATS) {
        int(o.handSizes[s], 0, 13);
        if (o.handSizes[s] !== 13 - plays.filter(p => p.seat === s).length)
            fail('hand count');
    }
    for (const s of ['NS', 'EW'])
        if (o.tricksWon[s] !== won[s])
            fail('trick count');
    if (o.hand.length !== o.handSizes[o.seat] || o.actingHand.length !== o.handSizes[o.actingSeat] || (o.dummy && o.dummy.cards.length !== o.handSizes[o.dummy.seat]))
        fail('known hand count');
    const visible = [...o.hand, ...(o.dummy && o.dummy.seat !== o.seat ? o.dummy.cards : []), ...plays.map(p => p.card)];
    if (new Set(visible.map(c => c.id)).size !== visible.length)
        fail('visible overlap');
    if (cardIds(legalCards(o.actingHand, o.currentTrick)) !== cardIds(o.legalCards))
        fail('legal cards');
    const voids = publicVoids(o);
    for (const [s, h] of [[o.seat, o.hand], ...(o.dummy ? [[o.dummy.seat, o.dummy.cards]] : [])]) {
        if (h.some(c => voids[s] & (1 << SUITS.indexOf(c.suit))))
            fail('known hand contradicts void');
        // A known remaining card also existed at every earlier discard.
        const remaining = [...h, ...plays.filter(p => p.seat === s).map(p => p.card)];
        for (const group of [...o.completedTricks.map(t => t.plays), o.currentTrick]) {
            for (const p of group)
                if (p.seat === s) {
                    if (!legalCards(remaining, group.slice(0, group.indexOf(p))).some(c => c.id === p.card.id))
                        fail('known historical revoke');
                    remaining.splice(remaining.findIndex(c => c.id === p.card.id), 1);
                }
        }
    }
    if (o.carding !== undefined) {
        obj(o.carding, ['agreement', 'robotSeats'], ['fromPlayPly']);
        if (!['none', 'attitude-first-follow-v1'].includes(o.carding.agreement) || !Array.isArray(o.carding.robotSeats))
            fail('carding');
        o.carding.robotSeats.forEach(seat);
        if (new Set(o.carding.robotSeats).size !== o.carding.robotSeats.length)
            fail('carding duplicate');
        if (o.carding.fromPlayPly !== undefined)
            int(o.carding.fromPlayPly, 0, 52);
    }
    const copy = structuredClone(o);
    for (const hand of [copy.hand, copy.actingHand, copy.legalCards, ...(copy.dummy ? [copy.dummy.cards] : [])])
        hand.sort(cardOrder);
    if (copy.carding)
        copy.carding.robotSeats.sort((a, b) => SEATS.indexOf(a) - SEATS.indexOf(b));
    return copy;
}
