/** Independent, bounded provenance/privacy verification. Uses only the exact
 * previously transcribed 52-card user board16 and its prior v361 explicit N7NT
 * prefix. No new deals, DDS, training, or playing-strength experiments. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { applyAction, applyCall, applyClaim, controllerFor, newGameFromDeal, replay, toRecord } from '../src/core/game';
import { PASS, SEATS, type Card, type GameState, type Hands } from '../src/core/types';
import { observe, type PlayObservation } from '../src/ai/observation';
import { agreementVersionFor } from '../src/ai/bid-strategy';
import { robotStepWithAdvisor } from '../src/controller/robot';
import { setSLProfile, SL_PROFILES } from '../src/ai/neural/browser-model';
import { decodeSession, emptySession, encodeSession, STORAGE_KEY } from '../src/persistence/session';
import { encodeSession as oldEncodeSession } from '../../v3.6.1-desktop/src/persistence/session';
import { holding } from './fixtures/v323-bidding';
import { beginDecision, finishDecision, FeedbackRecorder, publicFeedback, roomFeedback, validateCompletedFeedback, decodeFeedback, getFeedbackRecorder, FEEDBACK_LIMITS, FEEDBACK_STORAGE_KEY } from '../src/diagnostics/feedback';
import { saveFeedback } from '../src/diagnostics/export';
import { activeLine } from '../src/analysis/model';
import { decodeDocument, importDocument } from '../src/analysis/persistence';
import { LanRoom } from '../src/online/room';
import { createJoinNonce, LAN_SUPPORTED_AGREEMENTS, type RoomResponse } from '../src/online/protocol';
import type { PlayAdviceRequest, PlayDecision } from '../src/ai/play-advisor-types';

const directory = 'artifacts/v362-feedback-cashing-20261111';
const evidence: Record<string, unknown>[] = [];
const holdings = { N: '63.K83.AKQJT.Q75', E: 'KQ9.AJ72.8.AKJ63', S: '74.QT965.9762.92', W: 'AJT852.4.543.T84' };
const fixtureHands = Object.fromEntries(SEATS.map(seat => [seat, holding(holdings[seat])])) as Hands;
function fixture(prefix = true): GameState {
  let game = newGameFromDeal(1, 'user-board16-existing-deal-explicit-N7NT-prefix', structuredClone(fixtureHands), 'N', 'EW');
  game = { ...game, biddingSystem: 'two-over-one', agreementVersion: agreementVersionFor('two-over-one') };
  return prefix ? applyCall(game, 'N', { kind: 'bid', level: 7, strain: 'NT' }) : game;
}
function playPosition(): GameState {
  let game = fixture();
  for (let index = 0; index < 3; index++) game = applyCall(game, game.turn, PASS);
  return game;
}
const noPlay = { advise: async () => { throw Error('Independent bidding-only entry must never invoke DDS'); } };
const memoryStorage = () => {
  const map = new Map<string, string>();
  return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); }, removeItem: (key: string) => { map.delete(key); } };
};
beforeAll(async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => new Response(new Uint8Array(readFileSync(new URL('../public' + new URL(String(input), 'http://local').pathname, import.meta.url)))));
  expect(new Set(SEATS.flatMap(seat => fixtureHands[seat].map(card => card.id))).size).toBe(52);
  await setSLProfile('seed101-epoch08');
});
afterAll(() => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(`${directory}/independent-provenance-evidence.json`, JSON.stringify({
    scope: 'Independent functional provenance/privacy tests on the exact prior-v361 complete user board16. Explicit N7NT is an existing synthetic public prefix, not the unknown original auction. Functional test injections are not empirical playing-strength evidence.',
    newMotherDeals: 0, training: 0, DDSCalls: 0, productionEditedByThisAudit: false,
    holdings, holdingsSHA256: createHash('sha256').update(JSON.stringify(fixtureHands)).digest('hex'), evidence,
  }, null, 2) + '\n');
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

it('retains the exact v361 game/session data without adding fabricated historical reasons', () => {
  const game = fixture(), session = { ...emptySession(), game, gameSystem: 'two-over-one' as const };
  const old = oldEncodeSession(session), current = encodeSession(session);
  expect(current).toBe(old);
  expect(toRecord(decodeSession(old).game!)).toEqual(toRecord(game));
  expect(replay(toRecord(game))).toEqual(game);
  evidence.push({ test: 'v361-session-data-retention', canonicalRecord: toRecord(game), byteIdenticalSave: true });
});

it('captures the actual applied natural bid, frozen agreement, public observation and actual model hash', async () => {
  const before = fixture(), pending = beginDecision(before, 'two-over-one');
  const selected = await robotStepWithAdvisor(before, 'two-over-one', 'challenge', noPlay, false, true);
  const row = finishDecision(pending, selected.game, { bidTrace: selected.bidTrace });
  expect(row).not.toBeNull();
  expect(row!.action).toEqual(selected.game.actions.at(-1));
  expect(row!.observation).toEqual(observe(before));
  expect(row!.execution).toMatchObject({ appVersion: '3.6.2', system: 'two-over-one', agreementVersion: before.agreementVersion,
    selectedProfile: 'seed101-epoch08', loadedWeightsSHA256: SL_PROFILES['seed101-epoch08'].weightsSHA256 });
  for (const key of ['seed', 'hands', 'initialHands', 'customSetup']) expect(row!.observation).not.toHaveProperty(key);
  // Settings can change after the accepted computation; the actual trace remains authoritative.
  await setSLProfile('original-sl');
  expect(finishDecision(pending, selected.game, { bidTrace: selected.bidTrace })!.execution).toEqual(row!.execution);
  await setSLProfile('seed101-epoch08');
  const recorder = new FeedbackRecorder();
  expect(recorder.record(pending, selected.game, { bidTrace: selected.bidTrace })).toBe(true);
  const bundle = recorder.bundle(selected.game);
  expect(decodeFeedback(JSON.stringify(bundle)).record).toEqual(toRecord(selected.game));
  expect(bundle.coverage).toEqual({ recordedActionIndices: [1], missingActionIndices: [0], missingReason: 'not-captured' });
  const wrongWeights = structuredClone(bundle);
  wrongWeights.reasonRecords[0].bidTrace!.loadedWeightsSHA256 = '0'.repeat(64);
  wrongWeights.reasonRecords[0].execution.loadedWeightsSHA256 = '0'.repeat(64);
  expect(() => decodeFeedback(JSON.stringify(wrongWeights))).toThrow();
  const wrongAction = structuredClone(bundle);
  wrongAction.reasonRecords[0].bidTrace!.action = -1;
  expect(() => decodeFeedback(JSON.stringify(wrongAction))).toThrow();
  evidence.push({ test: 'actual-applied-natural-bid', row, coverage: bundle.coverage });
});

it('rejects stale context, a forged observation, a different action and skipped actions', async () => {
  const before = fixture(), pending = beginDecision(before, 'two-over-one');
  const selected = await robotStepWithAdvisor(before, 'two-over-one', 'challenge', noPlay, false, true);
  const applied = selected.game;
  for (const altered of [{ ...applied, board: 2 }, { ...applied, seed: 'unrelated' }, { ...applied, agreementVersion: 'stale-agreement' },
    { ...applied, actions: applied.actions.slice(0, 1) }, applyCall(applied, applied.turn, PASS)]) {
    expect(finishDecision(pending, altered, { bidTrace: selected.bidTrace })).toBeNull();
  }
  const forged = structuredClone(pending); forged.observation.hand[0].rank = 2;
  expect(finishDecision(forged, applied, { bidTrace: selected.bidTrace })).toBeNull();
  const wrongTrace = { ...selected.bidTrace!, call: PASS };
  expect(finishDecision(pending, applied, { bidTrace: wrongTrace })).toBeNull();
  evidence.push({ test: 'stale-or-forged-context', rejectedCases: 7 });
});

it('validates exact play inputs/output and rejects tampering while keeping complete and partial exports distinct', () => {
  const before = playPosition(), pending = beginDecision(before, 'two-over-one');
  const observation = observe(before) as PlayObservation;
  const next = applyAction(before, { kind: 'play', seat: before.turn, cardId: observation.legalCards[0].id });
  const recorder = new FeedbackRecorder();
  expect(recorder.record(pending, next, { warning: 'Functional legal-first-card injection; no advisor or DDS run' })).toBe(true);
  const bundle = recorder.bundle(next);
  expect(bundle.reasonRecords[0].observation).toEqual(observation);
  expect(decodeFeedback(JSON.stringify(bundle)).record).toEqual(toRecord(next));
  const tampered = structuredClone(bundle); tampered.reasonRecords[0].observation.hand.pop();
  expect(() => decodeFeedback(JSON.stringify(tampered))).toThrow();
  const wrongHash = structuredClone(bundle); wrongHash.reasonRecords[0].positionSHA256 = '0'.repeat(64);
  expect(() => decodeFeedback(JSON.stringify(wrongHash))).toThrow();
  const wrongCoverage = structuredClone(bundle); wrongCoverage.coverage.missingActionIndices = [];
  expect(() => decodeFeedback(JSON.stringify(wrongCoverage))).toThrow();
  expect(() => recorder.bundle(next, 'lan-host-completed')).toThrow();
  const completed = applyClaim(next, controllerFor(next), 0);
  expect(decodeFeedback(JSON.stringify(recorder.bundle(completed))).record).toEqual(toRecord(completed));
  expect(decodeFeedback(JSON.stringify(recorder.bundle(completed, 'lan-host-completed'))).visibility).toBe('lan-host-completed');
  evidence.push({ test: 'play-input-output-export-integrity', partialActionCount: next.actions.length, completePhase: completed.phase, tamperedInputsRejected: 3 });
});

it('restores bounded diagnostics after refresh and never changes normal saves when optional storage fails', () => {
  const storage = memoryStorage(), recorder = new FeedbackRecorder(storage), before = playPosition();
  const pending = beginDecision(before, 'two-over-one'), obs = observe(before) as PlayObservation;
  const next = applyAction(before, { kind: 'play', seat: before.turn, cardId: obs.legalCards[0].id });
  const session = { ...emptySession(), game: next, gameSystem: 'two-over-one' as const }, save = encodeSession(session);
  expect(recorder.record(pending, next)).toBe(true);
  recorder.flush();
  expect(new FeedbackRecorder(storage).bundle(next).reasonRecords).toEqual(recorder.bundle(next).reasonRecords);
  const failing = new FeedbackRecorder({ getItem: () => { throw Error('blocked'); }, setItem: () => { throw Error('quota'); } });
  expect(failing.record(pending, next)).toBe(true);
  failing.flush();
  expect(failing.bundle(next).reasonRecords).toHaveLength(1);
  expect(encodeSession(session)).toBe(save);
  expect(() => decodeFeedback(' '.repeat(FEEDBACK_LIMITS.fileChars + 1))).toThrow();
  expect(storage.map.size).toBe(1);
  expect(storage.map.get(FEEDBACK_STORAGE_KEY)!.length).toBeLessThanOrEqual(FEEDBACK_LIMITS.storageChars);
  const huge = 'x'.repeat(FEEDBACK_LIMITS.storageChars + 1);
  expect(recorder.record(pending, next, { warning: huge })).toBe(true);
  recorder.flush();
  expect(storage.map.get(FEEDBACK_STORAGE_KEY)!.length).toBeLessThanOrEqual(FEEDBACK_LIMITS.storageChars);
  expect(recorder.bundle(next).reasonRecords).toHaveLength(0);
  evidence.push({ test: 'refresh-quota-byte-bounds', persistedChars: storage.map.get(FEEDBACK_STORAGE_KEY)!.length, limits: FEEDBACK_LIMITS, oldSessionUnchanged: true });
});

it('does not synthesize reasons when importing/replaying a plain old record', () => {
  const game = fixture(), recorder = new FeedbackRecorder(), before = toRecord(game);
  const bundle = recorder.bundle(replay(before));
  expect(bundle.reasonRecords).toEqual([]);
  expect(bundle.coverage).toEqual({ recordedActionIndices: [], missingActionIndices: [0], missingReason: 'not-captured' });
  decodeFeedback(JSON.stringify(bundle));
  expect(recorder.bundle(game).reasonRecords).toEqual([]);
  expect(toRecord(game)).toEqual(before);
  evidence.push({ test: 'old-record-no-retroactive-reasons', coverage: bundle.coverage });
});

it('retains at most three diagnostic board identities without changing the same frozen 52-card deal', () => {
  const storage = memoryStorage(), recorder = new FeedbackRecorder(storage), variants: GameState[] = [];
  for (const board of [1, 2, 3, 4]) {
    // Board-number metadata variations exercise cache eviction only; all holdings and public actions are identical.
    const before = { ...playPosition(), board }, pending = beginDecision(before, 'two-over-one');
    const observation = observe(before) as PlayObservation;
    const next = applyAction(before, { kind: 'play', seat: before.turn, cardId: observation.legalCards[0].id });
    expect(next.initialHands).toEqual(fixtureHands);
    expect(recorder.record(pending, next)).toBe(true); variants.push(next);
  }
  recorder.flush();
  const stored = JSON.parse(storage.map.get(FEEDBACK_STORAGE_KEY)!);
  expect(stored.boards).toHaveLength(FEEDBACK_LIMITS.boards);
  expect(stored.boards.map((board: { record: { board: number } }) => board.record.board)).toEqual([2, 3, 4]);
  expect(recorder.bundle(variants[0]).reasonRecords).toHaveLength(0);
  expect(new FeedbackRecorder(storage).bundle(variants[3]).reasonRecords).toHaveLength(1);
  evidence.push({ test: 'three-board-cache-bound', metadataOnlyBoardVariants: [1,2,3,4], retained: [2,3,4], identicalOriginal52Cards: true });
});

it('exposes only the LAN viewer own/public cards, with no seed, host observations or hidden hands', () => {
  const room = new LanRoom({ biddingSystem: 'two-over-one', now: () => 0 });
  const internal = room as unknown as { game: GameState; revision: number };
  const ok = (value: RoomResponse) => { if (!value.ok) throw Error(value.code); return value; };
  const request = (payload: object) => room.request({ ...payload, supportedAgreements: LAN_SUPPORTED_AGREEMENTS });
  const joined = ok(request({ kind: 'join', roomCode: room.roomCode, seat: 'S', nonce: createJoinNonce() })), token = joined.token!;
  ok(request({ kind: 'action', token, id: 'ready-independent', revision: internal.revision, action: { kind: 'ready', ready: true } }));
  ok(request({ kind: 'action', token, id: 'start-independent', revision: internal.revision, action: { kind: 'startWithRobots' } }));
  internal.game = fixture();
  const snapshot = ok(request({ kind: 'poll', token })).snapshot;
  expect(snapshot).not.toHaveProperty('completedRecord');
  const injected = structuredClone(snapshot) as typeof snapshot & { seed?: string; initialHands?: Hands; token?: string };
  injected.seed = 'secret-seed'; injected.initialHands = fixtureHands; injected.token = 'secret-token';
  (injected.hand[0] as Card & { secret?: Hands }).secret = fixtureHands;
  const bundle = publicFeedback(injected), raw = JSON.stringify(bundle);
  const hostBundle = room.feedbackBundle();
  expect(hostBundle.visibility).toBe('lan-player-visible');
  expect(hostBundle.record).toBeNull(); expect(hostBundle.reasonRecords).toEqual([]);
  expect(bundle.record).toBeNull(); expect(bundle.reasonRecords).toEqual([]);
  expect(bundle.publicSnapshot!.hand).toEqual(fixtureHands.S);
  expect(bundle.publicSnapshot!.dummy).toBeNull();
  for (const secret of ['secret-seed', 'secret-token', 'initialHands', 'loadedWeightsSHA256']) expect(raw).not.toContain(secret);
  const visibleCards = bundle.publicSnapshot!.hand.map(card => card.id);
  for (const seat of ['N', 'E', 'W'] as const) for (const card of fixtureHands[seat]) expect(visibleCards).not.toContain(card.id);
  expect(decodeFeedback(raw).visibility).toBe('lan-player-visible');
  const illegal = structuredClone(bundle); (illegal.publicSnapshot as unknown as { seed: string }).seed = 'secret';
  expect(() => decodeFeedback(JSON.stringify(illegal))).toThrow();
  expect(() => new FeedbackRecorder().bundle(internal.game, 'lan-host-completed')).toThrow();
  let finished = playPosition();
  const firstVisible = observe(finished) as PlayObservation;
  finished = applyAction(finished, { kind: 'play', seat: finished.turn, cardId: firstVisible.legalCards[0].id });
  finished = applyClaim(finished, controllerFor(finished), 0);
  internal.game = finished;
  expect(room.feedbackBundle().visibility).toBe('lan-host-completed');
  expect(room.feedbackBundle().record).toEqual(toRecord(finished));
  const completedSnapshot = ok(request({ kind: 'poll', token })).snapshot;
  expect(completedSnapshot.completedRecord).toEqual(toRecord(finished));
  const clientFull = roomFeedback(completedSnapshot);
  expect(clientFull.visibility).toBe('lan-completed');
  expect(clientFull.reasonRecords).toEqual([]);
  expect(toRecord(replay(decodeFeedback(JSON.stringify(clientFull)).record!))).toEqual(toRecord(finished));
  const inconsistentBoard = structuredClone(completedSnapshot); inconsistentBoard.board = 2;
  expect(() => roomFeedback(inconsistentBoard)).toThrow();
  const inconsistentResult = structuredClone(completedSnapshot); inconsistentResult.result!.scoreNS += 1;
  expect(() => roomFeedback(inconsistentResult)).toThrow();
  const inconsistentSystem = structuredClone(completedSnapshot); inconsistentSystem.biddingSystem = 'precision';
  expect(() => roomFeedback(inconsistentSystem)).toThrow();
  const premature = structuredClone(snapshot); premature.completedRecord = toRecord(finished);
  expect(() => roomFeedback(premature)).toThrow();
  const inconsistentDummy = structuredClone(completedSnapshot); inconsistentDummy.dummy!.hand.pop();
  expect(() => roomFeedback(inconsistentDummy)).toThrow();
  const inconsistentCounts = structuredClone(completedSnapshot); inconsistentCounts.handCounts.N--;
  expect(() => roomFeedback(inconsistentCounts)).toThrow();
  const inconsistentController = structuredClone(completedSnapshot); inconsistentController.controller = 'E';
  expect(() => roomFeedback(inconsistentController)).toThrow();
  room.dispose();
  evidence.push({ test: 'lan-own-public-only', exportedSnapshotKeys: Object.keys(bundle.publicSnapshot!), hiddenCardsExposed: 0, record: null, reasonRecords: 0 });
  evidence.push({ test: 'finished-lan-client-full-roundtrip', visibility: clientFull.visibility, record: clientFull.record, mismatchedOrPrematureRecordsRejected: 7 });
});

it('uses the existing native save bridge and browser download without introducing sharing calls', async () => {
  const bundle = new FeedbackRecorder().bundle(fixture()), saveFile = vi.fn(async (_filename: string, _raw: string) => true), openFile = vi.fn(async () => null);
  vi.stubGlobal('window', { BridgeLabNativeFiles: { saveFile, openFile } });
  expect(await saveFeedback(bundle)).toBe(true);
  expect(saveFile).toHaveBeenCalledTimes(1);
  expect(saveFile.mock.calls[0][0]).toBe('BridgeLab-feedback-board-1.json');
  expect(decodeFeedback(saveFile.mock.calls[0][1]).record).toEqual(bundle.record);
  vi.stubGlobal('window', { BridgeLabNativeFiles: { saveFile: async () => false, openFile } });
  expect(await saveFeedback(bundle)).toBe(false);
  vi.stubGlobal('window', {});
  const click = vi.fn(), link = { href: '', download: '', click };
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:independent-test');
  const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.stubGlobal('document', { createElement: vi.fn(() => link) });
  expect(await saveFeedback(bundle)).toBe(true);
  expect(createObjectURL).toHaveBeenCalledTimes(1); expect(click).toHaveBeenCalledTimes(1);
  expect(link.download).toBe('BridgeLab-feedback-board-1.json'); expect(revokeObjectURL).toHaveBeenCalledWith('blob:independent-test');
  evidence.push({ test: 'native-browser-export', nativeSave: true, nativeCancellation: true, browserDownload: true, newShareCalls: 0 });
  vi.stubGlobal('window', undefined);
});

it('authorizes completed host traces only on demand and never captures a late stale advisor result', async () => {
  const calls: { request: PlayAdviceRequest; resolve: (value: PlayDecision) => void }[] = [];
  const advisor = { advise: vi.fn((request: PlayAdviceRequest) => new Promise<PlayDecision>(resolve => calls.push({ request, resolve }))), cancel: vi.fn() };
  const room = new LanRoom({ biddingSystem: 'two-over-one', now: () => 0, advisor });
  const authority = room as unknown as { game: GameState; revision: number; pendingRobot?: unknown; feedback: FeedbackRecorder };
  const recordSpy = vi.spyOn(authority.feedback, 'record');
  const ok = (value: RoomResponse) => { if (!value.ok) throw Error(value.code); return value; };
  const request = (payload: object) => room.request({ ...payload, supportedAgreements: LAN_SUPPORTED_AGREEMENTS });
  const host = ok(request({ kind: 'join', roomCode: room.roomCode, seat: 'S', nonce: createJoinNonce() })).token!;
  const guest = ok(request({ kind: 'join', roomCode: room.roomCode, seat: 'N', nonce: createJoinNonce() })).token!;
  let serial = 0;
  const act = (token: string, action: object) => ok(request({ kind: 'action', token, id: `ind-final-${serial++}`, revision: authority.revision, action }));
  act(host, { kind: 'ready', ready: true }); act(guest, { kind: 'ready', ready: true }); act(host, { kind: 'startWithRobots' });
  authority.game = fixture();
  const active = ok(request({ kind: 'poll', token: guest, includeFeedback: true }));
  expect(active).not.toHaveProperty('completedFeedback'); expect(active.snapshot).not.toHaveProperty('completedRecord');
  for (const key of ['seed', 'initialHands', 'hands', 'reasonRecords']) expect(active.snapshot).not.toHaveProperty(key);
  ok(request({ kind: 'poll', token: host }));
  for (let index = 0; index < 100 && authority.pendingRobot; index++) await new Promise(resolve => setTimeout(resolve, 1));
  expect(authority.pendingRobot).toBeUndefined();
  expect(authority.game.actions).toHaveLength(2); expect(recordSpy).toHaveBeenCalledTimes(1);
  for (let index = 0; index < 3; index++) authority.game = applyCall(authority.game, authority.game.turn, PASS);
  const beforePlay = authority.game, beforeCalls = recordSpy.mock.calls.length;
  ok(request({ kind: 'poll', token: host, includeFeedback: true }));
  for (let index = 0; index < 12; index++) await Promise.resolve();
  expect(calls).toHaveLength(1);
  const controlledDecision = (request: PlayAdviceRequest): PlayDecision => ({
    cardId: request.observation.legalCards[0].id, candidates: [], sampleCount: 0, attemptedSamples: 0, elapsedMs: 7,
    engine: 'safety', fallback: true, publicKey: 'independent-controlled-authority-fixture',
    reasonTags: ['functional-test-controlled-promise-no-dds'], diagnostics: { status: 'safety', requestedSamples: 0, completedSamples: 0 },
  });
  ok(request({ kind: 'leave', token: host }));
  calls[0].resolve(controlledDecision(calls[0].request));
  for (let index = 0; index < 12; index++) await Promise.resolve();
  expect(authority.game).toEqual(beforePlay); expect(recordSpy).toHaveBeenCalledTimes(beforeCalls);
  ok(request({ kind: 'resume', token: host })); ok(request({ kind: 'poll', token: host }));
  for (let index = 0; index < 12; index++) await Promise.resolve();
  expect(calls).toHaveLength(2);
  const acceptedDecision = controlledDecision(calls[1].request);
  calls[1].resolve(acceptedDecision);
  for (let index = 0; index < 12; index++) await Promise.resolve();
  expect(authority.game.actions).toHaveLength(beforePlay.actions.length + 1); expect(recordSpy).toHaveBeenCalledTimes(beforeCalls + 1);
  authority.game = applyClaim(authority.game, controllerFor(authority.game), 0);
  const ordinary = ok(request({ kind: 'poll', token: guest }));
  expect(ordinary).not.toHaveProperty('completedFeedback');
  const unauthorized = request({ kind: 'poll', token: 'invalid-token', includeFeedback: true });
  expect(unauthorized.ok).toBe(false); expect(unauthorized).not.toHaveProperty('completedFeedback'); expect(unauthorized).not.toHaveProperty('snapshot');
  const requested = ok(request({ kind: 'poll', token: guest, includeFeedback: true }));
  expect(requested.completedFeedback).toBeDefined();
  const full = decodeFeedback(JSON.stringify(requested.completedFeedback));
  expect(validateCompletedFeedback(full, requested.snapshot)).toEqual(full);
  const staleClickedSnapshot = structuredClone(requested.snapshot); staleClickedSnapshot.board = 2;
  expect(() => validateCompletedFeedback(full, staleClickedSnapshot)).toThrow();
  const wrongSource = structuredClone(full); wrongSource.reasonRecords[0].source = 'local';
  expect(() => validateCompletedFeedback(wrongSource, requested.snapshot)).toThrow();
  expect(full.record).toEqual(toRecord(authority.game)); expect(full.publicSnapshot).toBeNull(); expect(full.reasonRecords).toHaveLength(2);
  const bidRow = full.reasonRecords.find(row => row.action.kind === 'call')!;
  expect(bidRow.execution.loadedWeightsSHA256).toBe(SL_PROFILES['seed101-epoch08'].weightsSHA256);
  expect(bidRow.bidTrace!.loadedWeightsSHA256).toBe(SL_PROFILES['seed101-epoch08'].weightsSHA256);
  const playRow = full.reasonRecords.find(row => row.action.kind === 'play')!;
  expect(playRow.decision).toEqual(acceptedDecision); expect(playRow.observation).toEqual(calls[1].request.observation);
  expect(JSON.stringify(full)).not.toContain('completedFeedback');
  const appliedCall = recordSpy.mock.calls.at(-1)!;
  expect(authority.feedback.record(appliedCall[0], appliedCall[1], { decision: acceptedDecision, warning: '界'.repeat(100_000) })).toBe(true);
  const hostLocalOversized = room.feedbackBundle();
  expect(hostLocalOversized.reasonRecords).toHaveLength(2);
  const hostPayloadBytes = new TextEncoder().encode(JSON.stringify(hostLocalOversized)).byteLength;
  expect(hostPayloadBytes).toBeGreaterThan(240 * 1024);
  const limitedReply = ok(request({ kind: 'poll', token: guest, includeFeedback: true }));
  const limitedReplyBytes = new TextEncoder().encode(JSON.stringify(limitedReply)).byteLength;
  expect(limitedReplyBytes).toBeLessThanOrEqual(240 * 1024);
  const limitedBundle = validateCompletedFeedback(limitedReply.completedFeedback!, limitedReply.snapshot);
  expect(limitedBundle.record).toEqual(toRecord(authority.game));
  expect(limitedBundle.reasonRecords.length).toBeLessThan(hostLocalOversized.reasonRecords.length);
  expect(limitedBundle.coverage.missingReason).toBe('not-captured');
  expect(limitedBundle.coverage.missingActionIndices).toContain(playRow.actionIndex);
  expect(room.feedbackBundle().reasonRecords).toHaveLength(2);
  evidence.push({ test: 'on-demand-finished-authority-and-stale-apply', staleResultApplied: false, staleResultRecorded: false,
    ongoingFlagHasNoSecrets: true, ordinaryFinishedPollHasNoTraceBundle: true, invalidTokenHasNoPayload: true,
    requestedCompletedBundle: full, playTraceBoundary: 'Controlled functional safety response, not a DDS or playing-strength experiment.',
    relayByteBound: { maxBytes: 240 * 1024, hostPayloadBytes, limitedReplyBytes, canonicalRecordIntact: true,
      hostLocalRowsRetained: hostLocalOversized.reasonRecords.length, transmittedRows: limitedBundle.reasonRecords.length,
      explicitMissingCoverage: limitedBundle.coverage, oversizedFunctionalInjection: '100000 CJK characters on existing accepted play row; not a real runtime error or new deal' } });
  room.dispose();
});

it('prioritizes the normal session on quota pressure, evicts only feedback and keeps its memory export usable', async () => {
  vi.stubGlobal('window', undefined);
  const storage = memoryStorage(), removals: string[] = [];
  const game = playPosition(), session = { ...emptySession(), game, gameSystem: 'two-over-one' as const };
  storage.map.set(STORAGE_KEY, encodeSession(session));
  const retained = { 'bridgelab.analysis.document.v3.6': 'keep-analysis-sentinel', 'bridgelab.library.v3.6.keep': 'keep-library-sentinel', 'bridgelab.session.v3.5': '' };
  for (const [key, raw] of Object.entries(retained)) storage.map.set(key, raw);
  let quota = false, genericFailure = false, normalAttempts = 0;
  const guardedStorage = { ...storage,
    setItem: (key: string, raw: string) => {
      if (key === STORAGE_KEY) {
        normalAttempts++;
        if (genericFailure) throw new DOMException('blocked', 'SecurityError');
        if (quota && storage.map.has(FEEDBACK_STORAGE_KEY)) throw new DOMException('full', 'QuotaExceededError');
      }
      storage.map.set(key, raw);
    },
    removeItem: (key: string) => { removals.push(key); storage.map.delete(key); },
  };
  vi.stubGlobal('localStorage', guardedStorage);
  const recorder = getFeedbackRecorder(), pending = beginDecision(game, 'two-over-one');
  const observation = observe(game) as PlayObservation;
  const next = applyAction(game, { kind: 'play', seat: game.turn, cardId: observation.legalCards[0].id });
  expect(recorder.record(pending, next)).toBe(true); recorder.flush();
  expect(storage.map.has(FEEDBACK_STORAGE_KEY)).toBe(true);
  const { useGame, migrationReady } = await import('../src/controller/store');
  await migrationReady;
  useGame.setState({ ...session, activeMatch: null, thinking: false, paused: false, notice: null });
  normalAttempts = 0; quota = true;
  useGame.getState().setDelay(250);
  expect(normalAttempts).toBe(2);
  expect(storage.map.has(FEEDBACK_STORAGE_KEY)).toBe(false);
  expect(new Set(removals)).toEqual(new Set([FEEDBACK_STORAGE_KEY]));
  const saved = decodeSession(storage.map.get(STORAGE_KEY)!);
  expect(toRecord(saved.game!)).toEqual(toRecord(game)); expect(saved.delay).toBe(250);
  expect(useGame.getState().notice).toBeNull();
  expect(recorder.bundle(next).reasonRecords).toHaveLength(1);
  recorder.record(pending, next); recorder.flush();
  expect(storage.map.has(FEEDBACK_STORAGE_KEY)).toBe(false);
  for (const [key, raw] of Object.entries(retained)) expect(storage.map.get(key)).toBe(raw);
  const savedBeforeSecurityFailure = storage.map.get(STORAGE_KEY), removedCount = removals.length;
  genericFailure = true; normalAttempts = 0;
  useGame.getState().setDelay(0);
  expect(normalAttempts).toBe(1); expect(removals).toHaveLength(removedCount);
  expect(storage.map.get(STORAGE_KEY)).toBe(savedBeforeSecurityFailure);
  expect(useGame.getState().notice).toContain('自动保存失败');
  evidence.push({ test: 'normal-session-quota-priority', quotaAttempts: 2, evictedKeys: [...new Set(removals)], preservedOtherKeys: Object.keys(retained), memoryExportRetained: true, securityFailureDidNotEvict: true });
});


it('opens zero-play and one-play claimed feedback as exact read-only source lines without inventing cards', () => {
  const start = playPosition(), observation = observe(start) as PlayObservation;
  const afterOnePlay = applyAction(start, { kind: 'play', seat: start.turn, cardId: observation.legalCards[0].id });
  for (const [playedCards, beforeClaim] of [[0, start], [1, afterOnePlay]] as const) {
    const claimed = applyClaim(beforeClaim, controllerFor(beforeClaim), 0);
    const record = toRecord(claimed), recordBefore = JSON.stringify(record), gameBefore = JSON.stringify(claimed);
    const raw = JSON.stringify(new FeedbackRecorder().bundle(claimed));
    const decoded = decodeFeedback(raw);
    expect(decoded.record).toEqual(record);
    const document = importDocument(raw), restored = decodeDocument(JSON.stringify(document));
    expect(restored.source).toEqual(record);
    expect(restored).toMatchObject({ cursor: 0, activeBranch: null, branches: [], analysisContract: null });
    const line = activeLine(restored);
    expect(line.plays).toHaveLength(playedCards);
    expect(line.states).toHaveLength(playedCards + 1);
    expect(line.states.at(-1)).toEqual(beforeClaim);
    expect(line.states.every(state => state.phase === 'play' && state.claim === null && state.result === null)).toBe(true);
    expect(replay(restored.source)).toEqual(claimed);
    expect(JSON.stringify(record)).toBe(recordBefore);
    expect(JSON.stringify(decoded.record)).toBe(recordBefore);
    expect(JSON.stringify(document.source)).toBe(recordBefore);
    expect(JSON.stringify(claimed)).toBe(gameBefore);
    evidence.push({ test: 'claimed-feedback-analysis-without-invented-play', playedCards,
      states: line.states.length, plays: line.plays.length, sourceRecordUnchanged: true,
      claimActionPreserved: restored.source.actions.at(-1), DDSCalls: 0 });
  }
});
