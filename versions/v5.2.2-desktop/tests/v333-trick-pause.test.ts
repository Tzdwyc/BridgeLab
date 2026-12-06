import { readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { applyAction, controllerFor, replay } from '../src/core/game';
import { SEATS, type GameRecord, type GameState, type Seat } from '../src/core/types';
import { completedTrickPause, isTrickPaused, TRICK_PAUSE_MS } from '../src/controller/trick-pause';
import { useGame } from '../src/controller/store';
import { LanRoom } from '../src/online/room';
import { LAN_SUPPORTED_AGREEMENTS, type RoomResponse } from '../src/online/protocol';

// Previously archived record, read-only prefixes only. No new deal, card-choice
// policy, DDS evaluation, match, training or full-board experiment is run.
const archived = JSON.parse(readFileSync(new URL('../../v3.3.0-desktop/artifacts/v330-systems-drury-20261109/existing-board940.json', import.meta.url), 'utf8')).record as GameRecord;
function record(count: number, rotation = 0): GameRecord {
  const at = (seat: Seat) => SEATS[(SEATS.indexOf(seat) + rotation) % 4];
  const setup = archived.customSetup!;
  return { ...archived, actions: archived.actions.slice(0, count).map(action => ({ ...action, seat: at(action.seat) })),
    customSetup: { ...setup, dealer: at(setup.dealer), hands: Object.fromEntries(SEATS.map(seat => [at(seat), setup.hands[seat]])) as typeof setup.hands } };
}
function ok(response: RoomResponse) {
  if (!response.ok) throw new Error(response.code);
  return response.snapshot;
}
function authority(game: GameState, robots = false) {
  let clock = 0;
  const sessions = new Map(SEATS.filter(seat => !robots || seat === 'S').map(seat => [seat, {
    seat, token: seat, nonce: seat, lastSeen: 0, connected: true, ready: true, actions: new Map<string, string>(),
  }]));
  // Construct only the authority boundary around the archived state; deliberately
  // avoid the production constructor's random initial deal.
  const room: LanRoom = Object.assign(Object.create(LanRoom.prototype) as LanRoom, {
    roomCode: 'PAUSE3', biddingSystem: game.biddingSystem, agreementVersion: game.agreementVersion,
    sessions, host: sessions.get('S'), game, started: true, revision: 0, now: () => clock,
    timeoutMs: 15000, robotEpoch: 0, disposed: false, trickPause: null,
  });
  const ask = (payload: object) => room.request({ ...payload, supportedAgreements: LAN_SUPPORTED_AGREEMENTS });
  const poll = (seat: Seat = 'S') => ok(ask({ kind: 'poll', token: seat }));
  let serial = 0;
  const command = (seat: Seat, cardId: string) => ({ kind: 'action', token: seat, id: `p${serial++}`, revision: poll(seat).revision, action: { kind: 'play', cardId } });
  return { room, ask, poll, command, time: (ms: number) => { clock = ms; } };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test('fourth-card transition retains four cards for exactly one second and clears on reset/replay', () => {
  const before = replay(record(19)), after = applyAction(before, archived.actions[19]);
  const pause = completedTrickPause(before, after, 200);
  expect(pause?.plays).toEqual(after.completedTricks.at(-1)?.plays);
  expect(pause?.plays).toHaveLength(4);
  expect(isTrickPaused(pause, after, 1199)).toBe(true);
  expect(isTrickPaused(pause, after, 1200)).toBe(false);
  expect(completedTrickPause(after, before, 300)).toBeNull();
  expect(completedTrickPause(null, after, 300)).toBeNull();
  expect(isTrickPaused(pause, { ...after, board: after.board + 1 }, 300)).toBe(false);
  expect(completedTrickPause(replay(record(18)), before, 300)).toBeNull();
});

test('local controller blocks a fifth human click, claim and robot scheduling until hold expires', async () => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  const before = replay(record(19, 2));
  expect(controllerFor(before)).toBe('S');
  useGame.setState({ game: before, activeMatch: null, undo: [], paused: false, thinking: false, pendingRobotClaim: null, trickPause: null });
  useGame.getState().play('D14');
  const finished = useGame.getState().game!;
  expect(finished.completedTricks).toHaveLength(2);
  expect(useGame.getState().trickPause?.plays).toHaveLength(4);
  useGame.getState().play('C12');
  expect(useGame.getState().game).toBe(finished);
  expect(await useGame.getState().claim(0)).toMatchObject({ accepted: false });
  await useGame.getState().stepAI();
  expect(useGame.getState().thinking).toBe(false);
  vi.advanceTimersByTime(TRICK_PAUSE_MS - 1);
  useGame.getState().play('C12'); expect(useGame.getState().game).toBe(finished);
  vi.advanceTimersByTime(1);
  useGame.getState().play('C12');
  expect(useGame.getState().game!.actions).toHaveLength(finished.actions.length + 1);
  expect(useGame.getState().trickPause).toBeNull();
  useGame.getState().restart(); expect(useGame.getState().trickPause).toBeNull();
});

test('LAN authority locks the next action, suppresses legal cards, and deduplicates the fourth click', () => {
  const table = authority(replay(record(19)));
  const fourth = table.command('N', 'D14');
  const completed = ok(table.ask(fourth));
  expect(completed.trickPause).toEqual({ trickNumber: 2, remainingMs: 1000 });
  for (const seat of SEATS) expect(table.poll(seat).legalCardIds).toEqual([]);
  expect(ok(table.ask(fourth)).completedTricks).toHaveLength(2);
  const fifth = table.command('N', 'C12');
  expect(table.ask(fifth)).toMatchObject({ ok: false, code: 'TRICK_PAUSED' });
  table.time(999); expect(table.ask(fifth)).toMatchObject({ ok: false, code: 'TRICK_PAUSED' });
  table.time(1000);
  expect(ok(table.ask(fifth)).currentTrick).toHaveLength(1);
  expect(table.poll().trickPause).toBeUndefined();
  table.room.dispose();
});

test('final thirteenth trick has the same pause and host next-board action remains locked', () => {
  const before = replay(record(63));
  const table = authority(before);
  const last = archived.actions[63];
  if (last.kind !== 'play') throw new Error('Archived final action must be play');
  const result = ok(table.ask(table.command(controllerFor(before), last.cardId)));
  expect(result.phase).toBe('complete');
  expect(result.trickPause).toEqual({ trickNumber: 13, remainingMs: 1000 });
  expect(result.canNextBoard).toBe(false);
  expect(table.ask({ kind: 'action', token: 'S', id: 'next', revision: result.revision, action: { kind: 'nextBoard' } })).toMatchObject({ ok: false, code: 'TRICK_PAUSED' });
  table.time(1000);
  expect(table.poll().canNextBoard).toBe(true);
  expect(table.poll().trickPause).toBeUndefined();
  table.room.dispose();
});

test('LAN asynchronous robot fourth card cannot schedule another robot inside the hold', async () => {
  const table = authority(replay(record(19)), true);
  const advise = vi.fn(async () => ({ cardId: 'D14' }));
  Object.assign(table.room, { advisor: { advise, cancel: vi.fn() } });
  table.poll();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(advise).toHaveBeenCalledTimes(1);
  expect(table.poll().trickPause?.trickNumber).toBe(2);
  table.poll(); expect(advise).toHaveBeenCalledTimes(1);
  table.time(999); table.poll(); expect(advise).toHaveBeenCalledTimes(1);
  table.time(1000); table.poll();
  table.room.dispose();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(advise).toHaveBeenCalledTimes(1); // disposed before a new advisor call
});
