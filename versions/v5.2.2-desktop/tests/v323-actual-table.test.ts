import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { robotStepWithAdvisor } from '../src/controller/robot';
import { chooseLanBid } from '../src/ai/lan-bidding';
import { getSLModelState, setLookaheadEnabled } from '../src/ai/neural/browser-model';
import { applyAction, assertGameIntegrity, replay, toRecord } from '../src/core/game';
import { observe } from '../src/ai/observation';
import { pollLanRobot } from './fixtures/lan-async';
import { publicCallMeaningAt } from '../src/ai/bidding-semantics';
import { describeCall } from '../src/ai/bidding';
import { emptySession, encodeSession } from '../src/persistence/session';
import { biddingFixtures, fixtureGame, parseCall } from './fixtures/v323-bidding';
import { LanRoom } from '../src/online/room';
import { LAN_SUPPORTED_AGREEMENTS } from '../src/online/protocol';

const records: unknown[] = [];
const sessions: unknown[] = [];
const directory = process.env.V340_LAN_MIGRATION_OUTPUT ?? 'artifacts/v340-sequential-20261110/phase1/migrated-v323';
const baselineSource = 'artifacts/v340-sequential-20261110/phase1/legacy-keycard-entry-baseline.json';
const verifiedEntryBaselines = new Map<string, {legacyFixtureExpected:string;legacyDesktopCall:ReturnType<typeof parseCall>;legacyLanCall:ReturnType<typeof parseCall>}>(
  JSON.parse(readFileSync(baselineSource, 'utf8')).results.map((row: {id:string}) => [row.id, row]));
const advisor = { advise: vi.fn(async () => { throw Error('No play search in bidding verification'); }) };
beforeAll(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://localhost/').pathname;
    return new Response(new Uint8Array(readFileSync(new URL('../public' + path, import.meta.url))));
  });
  setLookaheadEnabled(false);
});
afterAll(() => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(`${directory}/controller-calls.json`, JSON.stringify(records, null, 2));
  writeFileSync(`${directory}/production-sessions.json`, JSON.stringify(sessions, null, 2));
  vi.unstubAllGlobals();
});

for (const row of biddingFixtures) {
  it(`${row.id}: desktop and LAN apply the expected call to the table`, async () => {
    const baseline = verifiedEntryBaselines.get(row.id);
    // Keep the old fixture value visible. The two baseline exceptions are
    // measured v333 desktop/LAN behavior, not a new bidding rule or oracle.
    if (baseline) {
      expect(row.expected).toBe(baseline.legacyFixtureExpected);
      expect(baseline.legacyDesktopCall).toEqual(baseline.legacyLanCall);
    }
    const expected = baseline?.legacyDesktopCall ?? parseCall(row.expected);
    const legacyEvidence = baseline ? { legacyExpected: parseCall(row.expected), baselineSource,
      expectationClassification: 'obsolete-fixture-predates-v333-desktop-and-lan' } : {};
    const before = fixtureGame(row);
    const desktop = await robotStepWithAdvisor(before, row.system, 'basic', advisor, false);
    const observation = observe(before);
    if (observation.phase !== 'auction') throw Error('Expected a frozen auction context');
    const selected = await chooseLanBid(observation, row.system);
    const lan = { game: applyAction(before, { kind: 'call', seat: before.turn, call: selected.call,
      ...(selected.trace?.reason ? { robotBid: { baselineCall: selected.trace.baselineCall, reason: selected.trace.reason } } : {}) }), warning: null };
    const room = new LanRoom({ biddingSystem: row.system });
    const joined = room.request({ kind: 'join', roomCode: room.roomCode, seat: 'S', nonce: 'a'.repeat(64), supportedAgreements: LAN_SUPPORTED_AGREEMENTS });
    if (!joined.ok) throw Error('Fixture host join rejected');
    // Install only the frozen starting position; the real authority poll must
    // select and apply the robot action, including public snapshot projection.
    Object.assign(room, { game: before, started: true });
    const snapshot = await pollLanRobot(room, joined.token!);
    records.push({ id: row.id, route: 'LAN-room-poll', expected, ...legacyEvidence,
      actual: snapshot.auction.at(-1)?.call, snapshot });
    expect(snapshot.auction.length).toBe(before.auction.length + 1);
    expect(snapshot.auction.at(-1)?.call).toEqual(expected);
    expect(snapshot.seats[before.turn]).toBe('robot');
    room.dispose();
    sessions.push({ id: row.id, expected, ...legacyEvidence, system: row.system, turn: before.turn,
      raw: encodeSession({ ...emptySession(), game: before, biddingSystem: row.system, gameSystem: row.system, delay: 1100, playStrength: 'basic' }) });
    for (const [route, result] of [['desktop', desktop], ['LAN', lan]] as const) {
      const action = result.game.actions.at(-1)!;
      const entry = result.game.auction.at(-1)!;
      const meaning = publicCallMeaningAt(result.game.auction, result.game.auction.length - 1, row.system);
      records.push({ id: row.id, route, expected, ...legacyEvidence, actual: entry.call,
        seat: entry.seat, action, warning: result.warning, meaning,
        description: describeCall(before.auction, before.turn, entry.call, row.system),
        ...(route === 'desktop' ? { model: getSLModelState().lastBid } : {}), record: toRecord(result.game) });
      assertGameIntegrity(result.game);
      expect(result.warning).toBeNull();
      expect(action.kind).toBe('call');
      expect(entry.seat).toBe(before.turn);
      expect(result.game.actions.length).toBe(before.actions.length + 1);
      expect(replay(toRecord(result.game)).auction).toEqual(result.game.auction);
      expect(entry.call).toEqual(expected);
      expect(meaning.defined).toBe(true);
    }
    expect(advisor.advise).not.toHaveBeenCalled();
  });
}
