import { expect, test } from 'vitest';
import { LanRoom } from '../src/online/room';
import { createJoinNonce, LAN_SUPPORTED_AGREEMENTS, type RoomAction, type RoomResponse } from '../src/online/protocol';
import { type GameState, type Seat } from '../src/core/types';
import { type PlayAdviceRequest } from '../src/ai/play-advisor-types';
import { LOCAL_CARDING } from '../src/ai/defensive-attitude';
import { robotStepWithAdvisor } from '../src/controller/robot';
import { functionalGame } from './fixtures/v331-lan-functional';

const ok = (response: RoomResponse) => { if (!response.ok) throw new Error(response.code); return response; };
const settle = async () => { for (let index = 0; index < 12; index++) await Promise.resolve(); };

test('actual local advisor boundary receives explicit roles, while its default remains legacy', async () => {
  const observations: PlayAdviceRequest[] = [];
  const advisor = { advise: async (request: PlayAdviceRequest) => { observations.push(request); throw new Error('finite fallback'); } };
  const state = functionalGame();
  await robotStepWithAdvisor(state, 'two-over-one', 'challenge', advisor, false, false, LOCAL_CARDING);
  expect(observations[0].observation.carding).toEqual(LOCAL_CARDING);
  await robotStepWithAdvisor(state, 'two-over-one', 'challenge', advisor);
  expect(observations[1].observation.carding).toBeUndefined();
});

test('actual LAN advisor gets only board-frozen robot seats and never labels disconnected humans as robots', async () => {
  let clock = 0, serial = 0;
  const requests: PlayAdviceRequest[] = [];
  const room: LanRoom = new LanRoom({ now: () => clock, timeoutMs: 1000, advisor: {
    advise: request => { requests.push(request); return new Promise(() => {}); }, cancel: () => {} } });
  const internal = room as unknown as { game: GameState; revision: number };
  const request = (payload: object) => room.request({ ...payload, supportedAgreements: LAN_SUPPORTED_AGREEMENTS });
  const tokens = new Map<Seat, string>();
  for (const seat of ['S', 'N'] as Seat[]) tokens.set(seat, ok(request({ kind: 'join', roomCode: room.roomCode, seat, nonce: createJoinNonce() })).token!);
  const act = (seat: Seat, action: RoomAction) => ok(request({ kind: 'action', token: tokens.get(seat), revision: internal.revision, id: `attitude-${serial++}`, action }));
  act('S', { kind: 'ready', ready: true }); act('N', { kind: 'ready', ready: true }); act('S', { kind: 'startWithRobots' });
  internal.game = functionalGame();
  ok(request({ kind: 'poll', token: tokens.get('S') })); await settle();
  expect(requests).toHaveLength(1);
  expect(requests[0].observation.carding).toEqual({ agreement: 'attitude-first-follow-v1', robotSeats: ['E', 'W'] });
  for (const privateKey of ['seed', 'hands', 'initialHands']) expect(requests[0].observation).not.toHaveProperty(privateKey);
  ok(request({ kind: 'leave', token: tokens.get('N') }));
  clock = 1;
  expect(ok(request({ kind: 'poll', token: tokens.get('S') })).snapshot.status).toBe('paused');
  expect(requests).toHaveLength(1);
  expect(request({ kind: 'join', roomCode: room.roomCode, seat: 'E', nonce: createJoinNonce() })).toMatchObject({ ok: false, code: 'ROOM_STARTED' });
  room.dispose();
});
