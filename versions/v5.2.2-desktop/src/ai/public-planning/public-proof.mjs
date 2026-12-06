import { SEATS, SUITS, nextSeat, sideOf } from "./core-types.mjs";
import { legalCards, trickWinner } from "./core-play.mjs";
import { normalizePublicProofObservation, publicVoids, publicPlays, historyKeys, cardOrder } from "./proof-observation.mjs";
export { normalizePublicProofObservation } from "./proof-observation.mjs";
// A serialized audit record is not an executable certificate. Only the original,
// fully frozen object created by this module instance may drive continuation.
const trustedCertificates = new WeakSet();
function freezeCertificate(cert, deadline) {
    const stack = [cert];
    const seen = new WeakSet();
    while (stack.length) {
        if (performance.now() >= deadline)
            return false;
        const object = stack.pop();
        if (seen.has(object))
            continue;
        seen.add(object);
        Object.freeze(object);
        for (const value of Object.values(object))
            if (value !== null && typeof value === 'object')
                stack.push(value);
    }
    // Register only after EVERY nested edge map, policy, observation and statistic
    // is frozen. A failed or partial finalization never becomes trusted.
    trustedCertificates.add(cert);
    return true;
}
const sorted = (h) => [...h].sort(cardOrder);
const deck = () => SUITS.flatMap(suit => Array.from({ length: 13 }, (_, i) => ({ id: `${suit}${i + 2}`, suit, rank: i + 2 })));
function identity(o) {
    // Explicit field order; never include board, hidden layouts, seeds, model estimates, or preferred card.
    return JSON.stringify([o.seat, o.vulnerability, o.contract.level, o.contract.strain, o.contract.doubled,
        o.contract.declarer, o.contract.dummy, o.contract.leader,
        o.auction.map(e => [e.seat, e.call.kind, e.call.kind === 'bid' ? [e.call.level, e.call.strain] : null]),
        o.carding ? [o.carding.agreement, o.carding.robotSeats, o.carding.fromPlayPly ?? null] : null]);
}
function initialize(o) {
    if (!o.dummy)
        throw new Error('Public proof requires exposed dummy');
    const controlled = o.seat === o.contract.declarer ? [o.contract.declarer, o.contract.dummy] : [o.seat];
    const hidden = SEATS.filter(s => s !== o.seat && s !== o.dummy.seat);
    const target = sideOf(o.seat) === sideOf(o.contract.declarer) ? o.contract.level + 6 : 8 - o.contract.level;
    const known = { N: null, E: null, S: null, W: null };
    known[o.seat] = sorted(o.hand);
    known[o.dummy.seat] = sorted(o.dummy.cards);
    const seen = new Set([...o.hand, ...o.dummy.cards, ...publicPlays(o).map(p => p.card)].map(c => c.id));
    const ctx = { controller: o.seat, side: sideOf(o.seat), target, trump: o.contract.strain, controlled, hidden, identity: identity(o) };
    const state = { known, pool: deck().filter(c => !seen.has(c.id)), sizes: { ...o.handSizes }, voids: publicVoids(o),
        won: { ...o.tricksWon }, completed: o.completedTricks.length, trick: structuredClone(o.currentTrick), actor: o.actingSeat };
    if (!feasible(state, ctx))
        throw new Error('Public proof: impossible public card capacities');
    return { ctx, state };
}
function key(s, c) {
    // All state components are public plus this controller's own known hand.
    return JSON.stringify([c.controller, c.side, c.target, c.trump,
        SEATS.map(t => s.known[t]?.map(v => v.id) ?? null), s.pool.map(v => v.id),
        SEATS.map(t => s.sizes[t]), SEATS.map(t => s.voids[t]), s.won.NS, s.won.EW,
        s.completed, s.actor, s.trick.map(p => [p.seat, p.card.id])]);
}
function allows(s, seat, card) { return !(s.voids[seat] & (1 << SUITS.indexOf(card.suit))); }
/** Exact matching feasibility for two hidden hands, without enumerating a complete deal. */
function feasible(s, c) {
    if (c.hidden.length !== 2)
        return false;
    const [a, b] = c.hidden;
    if (s.sizes[a] < 0 || s.sizes[b] < 0 || s.pool.length !== s.sizes[a] + s.sizes[b])
        return false;
    let forcedA = 0, forcedB = 0, both = 0;
    for (const card of s.pool) {
        const aa = allows(s, a, card), bb = allows(s, b, card);
        if (aa && bb)
            both++;
        else if (aa)
            forcedA++;
        else if (bb)
            forcedB++;
        else
            return false;
    }
    return forcedA <= s.sizes[a] && s.sizes[a] <= forcedA + both
        && forcedB <= s.sizes[b] && s.sizes[b] <= forcedB + both;
}
function step(s, c, card) {
    const h = s.known[s.actor];
    if (h ? !legalCards(h, s.trick).some(v => v.id === card.id)
        : !s.pool.some(v => v.id === card.id) || !allows(s, s.actor, card))
        return null;
    const n = { known: { ...s.known }, pool: s.pool, sizes: { ...s.sizes }, voids: { ...s.voids },
        won: { ...s.won }, completed: s.completed, trick: [...s.trick, { seat: s.actor, card }], actor: nextSeat(s.actor) };
    n.sizes[s.actor]--;
    if (s.trick.length && card.suit !== s.trick[0].card.suit)
        n.voids[s.actor] |= 1 << SUITS.indexOf(s.trick[0].card.suit);
    if (h)
        n.known[s.actor] = h.filter(v => v.id !== card.id);
    else {
        n.pool = s.pool.filter(v => v.id !== card.id);
        if (!feasible(n, c))
            return null;
    }
    if (n.trick.length === 4) {
        const winner = trickWinner(n.trick, c.trump);
        n.won[sideOf(winner)]++;
        n.completed++;
        n.actor = winner;
        n.trick = [];
    }
    return n;
}
const choices = (s) => s.known[s.actor] ? legalCards(s.known[s.actor], s.trick) : s.pool;
function boundedInt(v, fallback, min, max) {
    if (v === undefined)
        return fallback;
    if (!Number.isInteger(v) || v < min || v > max)
        throw new Error(`Public proof option must be integer ${min}..${max}`);
    return v;
}
/** Pure public-information AND/OR proof. No DDS, sampled layouts, policies, or real hidden hands. */
export function searchPublicProof(value, preferredCardId, options = {}) {
    const started = performance.now();
    const o = normalizePublicProofObservation(value);
    if (!o.legalCards.some(c => c.id === preferredCardId))
        throw new Error('Public proof preferred card is not legal');
    const maxNodes = boundedInt(options.maxNodes, 50_000, 1, 1_000_000);
    // Leave finalization headroom below the absolute 25-second core limit.
    const maxMs = boundedInt(options.maxMs, 5_000, 1, 24_000);
    const minTricks = boundedInt(options.minRemainingTricks, 2, 1, 5);
    const maxTricks = boundedInt(options.maxRemainingTricks, Math.max(4, minTricks), minTricks, 5);
    const target = sideOf(o.seat) === sideOf(o.contract.declarer) ? o.contract.level + 6 : 8 - o.contract.level;
    const stats = { nodes: 0, memoHits: 0, infeasibleBranches: 0, feasibleBranches: 0,
        elapsedMs: 0, needed: Math.max(0, target - o.tricksWon[sideOf(o.seat)]), remainingTricks: 13 - o.completedTricks.length,
        maxNodes, maxMs, exhausted: null, witnessNodes: 0 };
    const result = (status, cardId = preferredCardId, certificate) => {
        stats.elapsedMs = performance.now() - started;
        if (certificate) {
            // Finalize stats before freezing; no certificate member is written later.
            certificate.stats = { ...stats };
            if (!freezeCertificate(certificate, started + 25_000)) {
                stats.exhausted = 'time';
                stats.elapsedMs = performance.now() - started;
                return { status: 'unknown', cardId: preferredCardId, changed: false, stats: { ...stats } };
            }
        }
        return { status, cardId, changed: cardId !== preferredCardId, ...(certificate ? { certificate } : {}), stats: { ...stats } };
    };
    if (!stats.needed)
        return result('goal-satisfied');
    if (!o.dummy || stats.remainingTricks < minTricks || stats.remainingTricks > maxTricks)
        return result('outside-scope');
    const { ctx, state: root } = initialize(o);
    const rootKey = key(root, ctx);
    const memo = new Map();
    const graph = new Map();
    const budget = () => {
        if (performance.now() - started >= maxMs) {
            stats.exhausted = 'time';
            return false;
        }
        if (stats.nodes >= maxNodes) {
            stats.exhausted = 'nodes';
            return false;
        }
        return true;
    };
    const prove = (s) => {
        if (!budget())
            return 'unknown';
        stats.nodes++;
        const k = key(s, ctx);
        if (s.won[ctx.side] >= ctx.target) {
            graph.set(k, { actor: s.actor, kind: 'goal', edges: {} });
            return true;
        }
        if (s.won[ctx.side] + 13 - s.completed < ctx.target || s.completed === 13)
            return false;
        const cached = memo.get(k);
        if (cached !== undefined) {
            stats.memoHits++;
            return cached;
        }
        const controlled = ctx.controlled.includes(s.actor);
        const edges = {};
        let unresolved = false, count = 0;
        for (const card of choices(s)) {
            if (!budget())
                return 'unknown';
            const next = step(s, ctx, card);
            if (!next) {
                stats.infeasibleBranches++;
                continue;
            }
            stats.feasibleBranches++;
            count++;
            const v = prove(next);
            if (controlled && v === true) {
                graph.set(k, { actor: s.actor, kind: 'controlled', cardId: card.id, edges: { [card.id]: key(next, ctx) } });
                memo.set(k, true);
                return true;
            }
            if (!controlled && v === false) {
                memo.set(k, false);
                return false;
            }
            if (v === 'unknown')
                unresolved = true;
            if (!controlled && v === true)
                edges[card.id] = key(next, ctx);
        }
        // An empty move set is an inconsistent state, never a vacuous guarantee.
        if (!count || unresolved)
            return 'unknown';
        const v = !controlled;
        memo.set(k, v);
        if (v)
            graph.set(k, { actor: s.actor, kind: 'universal', edges });
        return v;
    };
    let unknown = false;
    const candidates = [o.legalCards.find(c => c.id === preferredCardId), ...o.legalCards.filter(c => c.id !== preferredCardId)];
    for (const card of candidates) {
        if (!budget()) {
            unknown = true;
            break;
        }
        const n = step(root, ctx, card);
        if (!n)
            throw new Error('Public proof inconsistent root move');
        const v = prove(n);
        if (v === 'unknown')
            unknown = true;
        if (v !== true)
            continue;
        graph.set(rootKey, { actor: root.actor, kind: 'controlled', cardId: card.id, edges: { [card.id]: key(n, ctx) } });
        const witness = {}, policy = {};
        const stack = [rootKey];
        while (stack.length) {
            if (performance.now() - started >= 25_000) {
                stats.exhausted = 'time';
                return result('unknown');
            }
            const k = stack.pop();
            if (Object.hasOwn(witness, k))
                continue;
            const node = graph.get(k);
            if (!node)
                throw new Error('Public proof missing successful witness');
            witness[k] = node;
            if (node.kind === 'controlled')
                policy[k] = node.cardId;
            stack.push(...Object.values(node.edges));
        }
        stats.witnessNodes = Object.keys(witness).length;
        const certificate = { version: 'public-proof-v1', controller: ctx.controller, side: ctx.side,
            targetTotalTricks: ctx.target, neededAtRoot: stats.needed, remainingTricksAtRoot: stats.remainingTricks,
            controlledSeats: [...ctx.controlled], identity: ctx.identity, rootKey, rootHistory: historyKeys(o), rootObservation: o,
            policy, witness, assumptions: { hiddenSeats: [...ctx.hidden], partnerControl: 'none',
                distribution: 'all-capacity-and-void-consistent', nonControlled: 'all-legal-actions' }, stats: { ...stats } };
        return result(card.id === preferredCardId ? 'preferred-proven' : 'alternative-proven', card.id, certificate);
    }
    return result(unknown || stats.exhausted ? 'unknown' : 'not-proven');
}
/** Follow an existing proof, including its intermediate universal branches.
 * Rejects another controller, unrelated history, changed own cards, and any
 * previous controlled action that did not execute the saved policy. */
export function lookupPublicProof(value, cert) {
    try {
        // Check provenance before reading fields: clones, proxies, edited records,
        // persisted JSON, and certificates from another worker/module are rejected.
        if (!cert || typeof cert !== 'object' || !trustedCertificates.has(cert))
            return { valid: false, reason: 'untrusted-certificate-object' };
        if (!cert || cert.version !== 'public-proof-v1')
            return { valid: false, reason: 'certificate-version' };
        const o = normalizePublicProofObservation(value);
        const origin = normalizePublicProofObservation(cert.rootObservation);
        if (o.seat !== cert.controller || origin.seat !== cert.controller || identity(o) !== cert.identity || identity(origin) !== cert.identity)
            return { valid: false, reason: 'controller-or-identity' };
        const { ctx, state: root } = initialize(origin);
        if (cert.side !== ctx.side || cert.targetTotalTricks !== ctx.target || JSON.stringify(cert.controlledSeats) !== JSON.stringify(ctx.controlled)
            || cert.neededAtRoot !== ctx.target - root.won[ctx.side] || cert.remainingTricksAtRoot !== 13 - root.completed
            || JSON.stringify(cert.assumptions) !== JSON.stringify({ hiddenSeats: ctx.hidden, partnerControl: 'none', distribution: 'all-capacity-and-void-consistent', nonControlled: 'all-legal-actions' }))
            return { valid: false, reason: 'certificate-scope' };
        const prefix = historyKeys(origin), actual = historyKeys(o);
        if (JSON.stringify(prefix) !== JSON.stringify(cert.rootHistory) || actual.length < prefix.length || prefix.some((v, i) => actual[i] !== v))
            return { valid: false, reason: 'not-root-successor' };
        let s = root, k = key(s, ctx);
        if (k !== cert.rootKey)
            return { valid: false, reason: 'root-key' };
        const extra = publicPlays(o).slice(prefix.length);
        for (const p of extra) {
            if (s.won[ctx.side] >= ctx.target)
                break;
            const node = cert.witness[k];
            if (!node || node.actor !== s.actor || p.seat !== s.actor)
                return { valid: false, reason: 'missing-successor-node' };
            if (ctx.controlled.includes(s.actor) && (node.kind !== 'controlled' || cert.policy[k] !== p.card.id || node.cardId !== p.card.id))
                return { valid: false, reason: 'controlled-policy-not-executed' };
            if (!ctx.controlled.includes(s.actor) && node.kind !== 'universal')
                return { valid: false, reason: 'invalid-universal-node' };
            const n = step(s, ctx, p.card);
            if (!n)
                return { valid: false, reason: 'infeasible-public-successor' };
            const nk = key(n, ctx);
            if (node.edges[p.card.id] !== nk)
                return { valid: false, reason: 'uncertified-public-successor' };
            s = n;
            k = nk;
        }
        // Once reached, the total trick target cannot be lost, but still require
        // actual public history and known cards to describe a legal root successor.
        if (s.won[ctx.side] >= ctx.target) {
            const consumed = s.completed * 4 + s.trick.length - prefix.length;
            for (const p of extra.slice(consumed)) {
                if (p.seat !== s.actor)
                    return { valid: false, reason: 'post-goal-turn' };
                const n = step(s, ctx, p.card);
                if (!n)
                    return { valid: false, reason: 'post-goal-illegal' };
                s = n;
            }
            k = key(s, ctx);
        }
        const current = initialize(o);
        if (key(current.state, current.ctx) !== k)
            return { valid: false, reason: 'observed-state-mismatch' };
        if (s.won[ctx.side] >= ctx.target)
            return { valid: true, goalSatisfied: true, cardId: null, stateKey: k };
        const node = cert.witness[k], action = cert.policy[k];
        if (!ctx.controlled.includes(s.actor) || !node || node.kind !== 'controlled' || node.cardId !== action
            || !o.legalCards.some(c => c.id === action) || !Object.hasOwn(node.edges, action))
            return { valid: false, reason: 'no-certified-controlled-action' };
        return { valid: true, goalSatisfied: false, cardId: action, stateKey: k };
    }
    catch (error) {
        return { valid: false, reason: error instanceof Error ? error.message : 'invalid-observation' };
    }
}
