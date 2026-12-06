import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migrationReady, useGame } from '../src/controller/store';
import { decideFullCloudTurn } from '../src/ai/cloud-full-strategy';
import { cloudStatus, CloudError } from '../src/ai/cloud-client';
import { cloudBidPublicDescriptionAt } from '../src/ai/cloud-bid-context';
import { historicalCallExplanation, recordedPublicCallMeaning } from '../src/ai/historical-bidding-presentation';
import { robotStepWithAdvisor } from '../src/controller/robot';
import { applyCall, controllerFor, isFinished, newGame, playCard, replay, toRecord } from '../src/core/game';
import { legalCards } from '../src/core/play';
import { PASS, type Call, type GameState, type Seat } from '../src/core/types';
import { decodeSession, emptySession, encodeSession, STORAGE_KEY } from '../src/persistence/session';
import { readAISession } from '../src/persistence/ai-session';
import { createMatch } from '../src/match/engine';

vi.mock('../src/ai/cloud-full-strategy', () => ({ decideFullCloudTurn: vi.fn() }));
vi.mock('../src/controller/robot', () => ({ robotStepWithAdvisor: vi.fn() }));

const bid: Call = { kind: 'bid', level: 1, strain: 'NT' };
const auctionBoard = (board = 1) => newGame(board, 'cloud-table-v510');
const config = { biddingSystem: 'sayc', playStrength: 'challenge' } as const;
const store = useGame.getState;
const cloud = vi.mocked(decideFullCloudTurn);
const local = vi.mocked(robotStepWithAdvisor);

function localStep(game: GameState) {
  const next = game.phase === 'auction'
    ? applyCall(game, game.turn, PASS)
    : playCard(game, game.turn, legalCards(game.hands[game.turn], game.currentTrick)[0].id);
  return { game: next, feedback: undefined as never, warning: null, decision: null };
}

function playPosition(board = 1) {
  let game = auctionBoard(board);
  game = applyCall(game, game.turn, bid);
  for (let i = 0; i < 3; i++) game = applyCall(game, game.turn, PASS);
  return game;
}

beforeEach(async () => {
  await migrationReady;
  vi.resetAllMocks();
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('indexedDB', undefined);
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path !== '/api/model/status') throw new Error('Unexpected request ' + path);
    return Response.json({ ok: true, session: 'mock-session', config: {
      baseUrl: 'https://api.openai.com/v1', model: 'gpt-5', remember: false,
      hasKey: true, reasoningApplies: true, reasoningEffort: 'medium',
    } });
  }));
  await cloudStatus();
  store().setPaused(true);
  store().setCloudRobots(false);
  useGame.setState({ ...emptySession(), game: auctionBoard(), paused: false, thinking: false, activeMatch: null,
    cloudRobots: false, mainRobotModel: undefined, cloudRobotStatus: null, cloudRobotBlocked: false, cloudRobotCanUseLocal: false, cloudRobotRequests: 0,
    referenceThinking: false, pendingRobotClaim: null, trickPause: null });
  local.mockImplementation(async game => localStep(game));
});

afterEach(() => {
  store().setPaused(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('attributes exact model calls, including pass and double, and preserves AI mode on restart', async () => {
  await store().stepAI();
  expect(cloud).not.toHaveBeenCalled();
  expect(store().game?.actions[0].robotDecision).toEqual({ source: 'local', controller: 'N' });
  local.mockClear();
  useGame.setState({ game: auctionBoard() });
  cloud.mockImplementation(async (obs, _system, { onRequest }) => {
    onRequest?.();
    const action: Call = obs.seat === 'N' ? bid : { kind: 'double' };
    return { action, reason: `模型选择 ${action.kind}` };
  });
  store().setCloudRobots(true);
  await store().stepAI();
  await store().stepAI();
  expect(store().game?.actions).toEqual([
    { kind: 'call', seat: 'N', call: bid, robotDecision: { source: 'cloud', controller: 'N' } },
    { kind: 'call', seat: 'E', call: { kind: 'double' }, robotDecision: { source: 'cloud', controller: 'E' } },
  ]);
  expect(local).not.toHaveBeenCalled();
  expect(store().cloudRobotRequests).toBe(2);
  const record = toRecord(store().game!);
  expect(toRecord(replay(record))).toEqual(record);
  expect(decodeSession(encodeSession(store())).game?.actions).toEqual(record.actions);
  expect(JSON.stringify(record)).not.toContain('cloudRobots');
  store().restart();
  expect(store()).toMatchObject({ cloudRobots: true, cloudRobotStatus: null, cloudRobotBlocked: false, cloudRobotRequests: 0, game: { actions: [] } });
  await store().stepAI();
  expect(cloud).toHaveBeenCalledTimes(3);
  expect(store().game?.actions[0].robotDecision?.source).toBe('cloud');
});

it('publishes only the approved meaning of an AI call and keeps the model analysis in the seat journal', async () => {
  const privateAnalysis = '北家私有持牌分析';
  const injectedMeaning = '把东家的私有牌误当成叫牌含义';
  let approved: string | undefined;
  await store().start('public-call-meaning');
  cloud.mockImplementation(async (obs, system, options) => {
    options.onRequest?.();
    approved = cloudBidPublicDescriptionAt([{ seat: obs.actingSeat, call: bid }], 0, system);
    return { action: obs.auction.length === 0 ? bid : PASS, reason: privateAnalysis,
      publicCallMeaning: obs.auction.length === 0 ? approved : injectedMeaning,
      history: { controller: obs.seat, phase: 'auction', auctionLength: obs.auction.length + 1, playPly: 0,
        completeTricks: 0, dummyRevealed: false, promiseSnapshots: { N: undefined, E: undefined, S: undefined, W: undefined },
        messages: [{ role: 'assistant', content: privateAnalysis }] } };
  });
  await store().stepAI();
  await store().stepAI();
  expect(approved).toBeTruthy();
  const saved = localStorage.getItem(STORAGE_KEY)!;
  expect(saved).not.toContain(privateAnalysis);
  expect(saved).not.toContain(injectedMeaning);
  const game = decodeSession(saved).game!;
  expect(recordedPublicCallMeaning(game, 0)).toBe(approved);
  expect(historicalCallExplanation(game, 0)).toBe(approved);
  expect(game.actions[0]).toMatchObject({ publicCallMeaning: approved, robotDecision: { source: 'cloud' } });
  expect(game.actions[1]).not.toHaveProperty('publicCallMeaning');
  expect(historicalCallExplanation(game, 1)).toBeTruthy();
  const tampered = { ...game, actions: game.actions.map((action, index) => index === 0 && action.kind === 'call'
    ? { ...action, publicCallMeaning: injectedMeaning } : action) };
  expect(recordedPublicCallMeaning(tampered, 0)).toBeUndefined();
  expect(historicalCallExplanation(tampered, 0, injectedMeaning)).not.toContain(injectedMeaning);
  expect(JSON.stringify((await readAISession())?.journal)).toContain(privateAnalysis);
});

it('asks the model only for play choices and continues each controller’s plan after forced plays', async () => {
  const plans = new Map<Seat, string>();
  const viewed: { controller: Seat; acting: Seat; count: number; dummyVisible: boolean }[] = [];
  cloud.mockImplementation(async (obs, _system, options) => {
    options.onRequest?.();
    expect(obs.phase).toBe('play');
    if (obs.phase !== 'play') throw new Error('expected play');
    expect(options.plan).toBe(plans.get(obs.seat));
    const plan = `plan for ${obs.seat}/${viewed.length}`;
    plans.set(obs.seat, plan);
    viewed.push({ controller: obs.seat, acting: obs.actingSeat, count: obs.legalCards.length, dummyVisible: !!obs.dummy });
    expect(obs).not.toHaveProperty('initialHands');
    expect(obs).not.toHaveProperty('hands');
    expect(obs).not.toHaveProperty('seed');
    return { action: obs.legalCards.at(-1)!.id, reason: '模型选牌', plan,
      history: { controller: obs.seat, messages: [], phase: 'play', auctionLength: obs.auction.length,
        playPly: viewed.length, completeTricks: obs.completedTricks.length, dummyRevealed: !!obs.dummy,
        promiseSnapshots: { N: undefined, E: undefined, S: undefined, W: undefined } } };
  });
  useGame.setState({ game: playPosition() });
  store().setCloudRobots(true);
  let forcedBeforeLastTrick = 0;
  let decisionCount = 0;
  for (let ply = 0; ply < 52; ply++) {
    const before = store().game!;
    expect(controllerFor(before)).not.toBe('S'); // North controls both North and South on this deal.
    const cards = legalCards(before.hands[before.turn], before.currentTrick);
    const forced = cards.length === 1;
    if (forced && ply < 48) forcedBeforeLastTrick++;
    if (!forced) decisionCount++;
    await store().stepAI();
    expect(store().game!.actions.at(-1)).toEqual({ kind: 'play', seat: before.turn,
      cardId: cards.at(-1)!.id,
      ...(!forced && { robotDecision: { source: 'cloud', controller: controllerFor(before), reason: '模型选牌' } }) });
    expect(store().cloudRobotRequests).toBe(decisionCount);
    expect(store().pendingRobotClaim).toBeNull();
    useGame.setState({ trickPause: null });
  }
  expect(viewed[0]).toMatchObject({ controller: 'E', acting: 'E', dummyVisible: false });
  expect(viewed.filter(row => row.controller === 'N').map(row => row.acting)).toContain('S');
  expect(viewed.every(row => row.count > 1)).toBe(true);
  expect(forcedBeforeLastTrick).toBeGreaterThan(0);
  expect(cloud).toHaveBeenCalledTimes(52 - 4 - forcedBeforeLastTrick);
  expect(local).not.toHaveBeenCalled();
  expect(isFinished(store().game!)).toBe(true);
  expect(JSON.stringify(toRecord(store().game!))).not.toContain('plan for ');
  expect(localStorage.getItem(STORAGE_KEY)).not.toContain('plan for ');
});

it('plays a mandatory follow card directly in ordinary robot mode', async () => {
  let game = playPosition();
  let cards = legalCards(game.hands[game.turn], game.currentTrick);
  while (cards.length > 1) {
    game = playCard(game, game.turn, cards.at(-1)!.id);
    cards = legalCards(game.hands[game.turn], game.currentTrick);
  }
  expect(game.completedTricks.length).toBeLessThan(12);
  expect(game.hands[game.turn].length).toBeGreaterThan(1);
  expect(cards).toHaveLength(1);
  useGame.setState({ game });
  await store().stepAI();
  expect(store().game!.actions.at(-1)).toEqual({ kind: 'play', seat: game.turn, cardId: cards[0].id });
  expect(store().pendingRobotClaim).toBeNull();
  expect(cloud).not.toHaveBeenCalled();
  expect(local).not.toHaveBeenCalled();
});

it('plays the final trick for a South declarer, including dummy, with pause and undo and no advisors', async () => {
  let game = playPosition(3);
  while (game.completedTricks.length < 12 || controllerFor(game) !== 'S') {
    game = playCard(game, game.turn, legalCards(game.hands[game.turn], game.currentTrick)[0].id);
  }
  expect(game.contract?.declarer).toBe('S');
  expect(game.hands[game.turn]).toHaveLength(1);
  useGame.setState({ game });
  store().setCloudRobots(true);
  useGame.setState({ cloudRobotBlocked: true, cloudRobotStatus: '之前的 AI 请求失败', cloudRobotRequests: 7 });

  store().setPaused(true);
  await store().stepAI();
  expect(store().game).toBe(game);
  expect(store().cloudRobotBlocked).toBe(true);
  store().setPaused(false);
  await store().stepAI();
  expect(store().game!.actions.at(-1)).toEqual({ kind: 'play', seat: game.turn, cardId: game.hands[game.turn][0].id });
  expect(store().undo.at(-1)).toBe(game.actions.length);
  expect(store()).toMatchObject({ cloudRobots: true, cloudRobotBlocked: false, cloudRobotStatus: null, cloudRobotRequests: 7 });

  store().undoDecision();
  expect(toRecord(store().game!)).toEqual(toRecord(game));
  store().play(game.hands[game.turn][0].id);
  while (!isFinished(store().game!)) {
    const before = store().game!;
    await store().stepAI();
    expect(store().game!.actions.at(-1)).toEqual({ kind: 'play', seat: before.turn, cardId: before.hands[before.turn][0].id });
    expect(store().game!.actions).toHaveLength(before.actions.length + 1);
  }
  expect(store().game?.completedTricks).toHaveLength(13);
  expect(store().game?.result).toBeTruthy();
  expect(store().game?.claim).toBeNull();
  expect(store().pendingRobotClaim).toBeNull();
  expect(store().cloudRobotRequests).toBe(7);
  expect(cloud).not.toHaveBeenCalled();
  expect(local).not.toHaveBeenCalled();
});

it('holds the exact turn after auth and rejects auto-step until the player retries', async () => {
  const before = store().game;
  cloud.mockImplementationOnce(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    throw new CloudError('auth');
  }).mockImplementationOnce(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    return { action: PASS, reason: '实力不足，选择不叫' };
  });
  store().setCloudRobots(true);
  await store().stepAI();
  expect(store().game).toBe(before);
  expect(store()).toMatchObject({ cloudRobots: true, cloudRobotBlocked: true, cloudRobotRequests: 1, thinking: false });
  expect(store().cloudRobotStatus).toContain('认证失败');
  store().setCloudRobots(true);
  await store().stepAI();
  expect(cloud).toHaveBeenCalledTimes(1);
  await store().retryCloudRobot();
  expect(store().game?.actions).toEqual([{ kind: 'call', seat: 'N', call: PASS,
    robotDecision: { source: 'cloud', controller: 'N' } }]);
  expect(store()).toMatchObject({ cloudRobotBlocked: false, cloudRobotStatus: null, cloudRobotRequests: 2 });
  expect(local).not.toHaveBeenCalled();
});

it.each([
  ['model_output_limit', '输出额度'],
  ['model_stream_required', '要求流式响应'],
  ['model_unavailable', '无法使用所选模型'],
  ['model_parameter', '拒绝了请求参数'],
  ['tested_model_required', '尚未在当前接口和密钥下通过连接测试'],
  ['context_length_exceeded', '可用上下文不足'],
])('explains %s and preserves the pending play', async (code, message) => {
  const before = playPosition();
  useGame.setState({ game: before });
  cloud.mockImplementationOnce(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    throw new CloudError(code);
  });

  store().setCloudRobots(true);
  await store().stepAI();

  expect(store().game).toBe(before);
  expect(store()).toMatchObject({ cloudRobotBlocked: true, cloudRobotRequests: 1, thinking: false });
  expect(store().cloudRobotStatus).toContain(message);
  expect(local).not.toHaveBeenCalled();
});

it('counts original and correction requests after a reload with an old request limit preference', async () => {
  localStorage.setItem('bridgelab.cloud-robot-request-limit.v1', '40');
  useGame.setState({ cloudRobotRequests: 40 });
  cloud.mockImplementation(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    onRequest?.();
    return { action: bid, reason: '模型选择无将' };
  });
  store().setCloudRobots(true);
  vi.resetModules();
  const reloaded = await import('../src/controller/store');
  await reloaded.migrationReady;
  const current = reloaded.useGame.getState;
  try {
    await current().stepAI();
    expect(current().game?.actions).toEqual([{ kind: 'call', seat: 'N', call: bid,
      robotDecision: { source: 'cloud', controller: 'N' } }]);
    expect(current()).toMatchObject({ cloudRobots: true, cloudRobotBlocked: false, cloudRobotRequests: 42 });
    expect(local).not.toHaveBeenCalled();
  } finally {
    current().setPaused(true);
  }
});

it.each(['auction', 'play'] as const)('accepts a slow %s response after offering a local action at 60 seconds', async phase => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  if (phase === 'play') useGame.setState({ game: playPosition() });
  const before = store().game;
  let complete!: () => void;
  let signal: AbortSignal | undefined;
  cloud.mockImplementation(async (obs, _system, options) => {
    options.onRequest?.();
    expect(options.timeoutMs).toBeUndefined();
    signal = options.signal;
    await new Promise<void>(resolve => { complete = resolve; });
    return { action: obs.phase === 'auction' ? bid : obs.legalCards[0].id, reason: '迟到的合法动作' };
  });
  store().setCloudRobots(true);
  const pending = store().stepAI();
  await vi.advanceTimersByTimeAsync(59_999);
  expect(store()).toMatchObject({ thinking: true, cloudRobotCanUseLocal: false });
  await store().useLocalRobotOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(store()).toMatchObject({ thinking: true, cloudRobotCanUseLocal: true, cloudRobotBlocked: false });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(signal?.aborted).toBe(false);
  expect(store().game).toBe(before);
  expect(local).not.toHaveBeenCalled();
  complete();
  await pending;
  expect(store().game?.actions).toHaveLength(before!.actions.length + 1);
  expect(store().game?.actions.at(-1)?.robotDecision).toEqual({ source: 'cloud', controller: controllerFor(before!),
    ...(phase === 'play' && { reason: '迟到的合法动作' }) });
  expect(store()).toMatchObject({ cloudRobots: true, thinking: false, cloudRobotCanUseLocal: false, cloudRobotBlocked: false });
  expect(local).not.toHaveBeenCalled();
});

it('applies the local choice once, discards the racing cloud answer and sends the next turn to AI', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  let completeCloud!: () => void;
  let completeLocal!: () => void;
  let signal: AbortSignal | undefined;
  cloud.mockImplementationOnce(async (_obs, _system, options) => {
    options.onRequest?.();
    signal = options.signal;
    await new Promise<void>(resolve => { completeCloud = resolve; });
    return { action: bid, reason: '已取消的模型动作' };
  }).mockImplementationOnce(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    return { action: bid, reason: '下一席的模型动作' };
  });
  local.mockImplementationOnce(async game => {
    await new Promise<void>(resolve => { completeLocal = resolve; });
    return localStep(game);
  });
  store().setCloudRobots(true);
  const pending = store().stepAI();
  await vi.advanceTimersByTimeAsync(60_000);
  const override = store().useLocalRobotOnce();
  await store().useLocalRobotOnce();
  await store().stepAI();
  expect(signal?.aborted).toBe(true);
  expect(local).toHaveBeenCalledTimes(1);
  expect(cloud).toHaveBeenCalledTimes(1);
  await pending;
  completeCloud();
  await vi.advanceTimersByTimeAsync(0);
  expect(store()).toMatchObject({ cloudRobots: true, thinking: true, cloudRobotCanUseLocal: false, game: { actions: [] } });
  completeLocal();
  await override;
  expect(store().game?.actions).toEqual([{ kind: 'call', seat: 'N', call: PASS,
    robotDecision: { source: 'local', controller: 'N' } }]);
  await store().useLocalRobotOnce();
  await store().stepAI();
  expect(store().game?.actions.at(-1)).toEqual({ kind: 'call', seat: 'E', call: bid,
    robotDecision: { source: 'cloud', controller: 'E' } });
  expect(store()).toMatchObject({ cloudRobots: true, cloudRobotCanUseLocal: false, cloudRobotRequests: 2 });
  expect(local).toHaveBeenCalledTimes(1);
  expect(cloud).toHaveBeenCalledTimes(2);
});

it('allows one local action after a hard cloud failure without changing robot mode', async () => {
  const before = store().game;
  cloud.mockImplementationOnce(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    throw new CloudError('auth');
  }).mockImplementationOnce(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    return { action: bid, reason: '恢复云端决策' };
  });
  store().setCloudRobots(true);
  await store().stepAI();
  expect(store().game).toBe(before);
  expect(store().cloudRobotBlocked).toBe(true);
  expect(local).not.toHaveBeenCalled();
  await store().useLocalRobotOnce();
  expect(store().game?.actions[0].robotDecision).toEqual({ source: 'local', controller: 'N' });
  expect(store()).toMatchObject({ cloudRobots: true, cloudRobotCanUseLocal: false, cloudRobotBlocked: false });
  await store().stepAI();
  expect(store().game?.actions[1].robotDecision?.source).toBe('cloud');
  expect(local).toHaveBeenCalledTimes(1);
});

it('rejects an illegal response without saving or running a local decision', async () => {
  useGame.setState({ game: playPosition() });
  const before = store().game;
  cloud.mockImplementation(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    return { action: bid, reason: '错误阶段的叫品' };
  });
  store().setCloudRobots(true);
  await store().stepAI();
  expect(store().game).toBe(before);
  expect(store().cloudRobotBlocked).toBe(true);
  expect(local).not.toHaveBeenCalled();
});

it.each(['undo', 'restart', 'paste', 'off', 'pause'] as const)('cancels an in-flight turn on %s and discards the late action', async change => {
  let game = auctionBoard();
  for (let i = 0; i < 2; i++) game = applyCall(game, game.turn, PASS);
  useGame.setState({ game });
  store().call(bid);
  store().setCloudRobots(true);
  let complete!: () => void;
  let signal: AbortSignal | undefined;
  cloud.mockImplementation(async (_obs, _system, options) => {
    options.onRequest?.();
    signal = options.signal;
    await new Promise<void>(resolve => { complete = resolve; });
    return { action: PASS, reason: '本轮已经取消' };
  });
  const pending = store().stepAI();
  if (change === 'undo') store().undoDecision();
  if (change === 'restart') store().restart();
  if (change === 'paste') await store().startCustom({ id: 'paste', name: 'Pasted board', hands: game.initialHands, dealer: 'W', vulnerability: 'Both' });
  if (change === 'off') store().setCloudRobots(false);
  if (change === 'pause') store().setPaused(true);
  // The caller returns immediately even though the connector has not returned.
  await pending;
  expect(signal?.aborted).toBe(true);
  expect(store().thinking).toBe(false);
  expect(store().cloudRobotBlocked).toBe(false);
  const after = store().game;
  expect(after?.actions).toHaveLength(change === 'undo' ? 2 : change === 'restart' || change === 'paste' ? 0 : 3);
  if (change === 'paste') expect(store()).toMatchObject({ cloudRobots: true, game: { seed: 'custom:paste', turn: 'W' } });
  complete();
  await Promise.resolve();
  expect(store().game).toBe(after);
  expect(local).not.toHaveBeenCalled();
});

it('invalidates an unfinished local turn when the player enables AI', async () => {
  let complete!: () => void;
  local.mockImplementationOnce(async game => {
    await new Promise<void>(resolve => { complete = resolve; });
    return localStep(game);
  });
  const pending = store().stepAI();
  store().setCloudRobots(true);
  cloud.mockImplementation(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    return { action: bid, reason: '模型选择开叫' };
  });
  await store().stepAI();
  complete();
  await pending;
  expect(store().game?.actions).toEqual([{ kind: 'call', seat: 'N', call: bid,
    robotDecision: { source: 'cloud', controller: 'N' } }]);
});

it.each([true, false])('preserves robot mode %s across practice boards and restarts', cloudRobots => {
  let finished = auctionBoard();
  for (let i = 0; i < 4; i++) finished = applyCall(finished, finished.turn, PASS);
  useGame.setState({ game: finished, cloudRobots, cloudRobotRequests: 3 });
  store().nextBoard();
  expect(store()).toMatchObject({ cloudRobots, cloudRobotStatus: null, cloudRobotBlocked: false, cloudRobotRequests: 0, game: { board: 2, actions: [] } });
  store().restart();
  expect(store()).toMatchObject({ cloudRobots, game: { board: 2, actions: [] } });
});

it('defaults fresh practice, pasted deals, total and assisted IMP matches to AI', async () => {
  await store().start('cloud-practice');
  expect(store()).toMatchObject({ cloudRobots: true, game: { seed: 'cloud-practice' } });
  store().setCloudRobots(false);
  await store().startCustom({ id: 'practice', name: 'Custom board', hands: auctionBoard().initialHands, dealer: 'W', vulnerability: 'Both' });
  expect(store()).toMatchObject({ cloudRobots: true, game: { seed: 'custom:practice', turn: 'W' } });
  await store().startMatch({ mode: 'total', seed: 'total-cloud' });
  expect(store()).toMatchObject({ cloudRobots: true, activeMatch: { mode: 'total', cloudRobots: true } });
  await store().startMatch({ mode: 'imp', assisted: true, seed: 'assisted-cloud' });
  expect(store()).toMatchObject({ cloudRobots: true, activeMatch: { mode: 'imp', assisted: true, cloudRobots: true } });
});

it('honors explicit local setup and disallows main-table AI in unassisted IMP', async () => {
  await store().startMatch({ mode: 'total' }, false);
  expect(store()).toMatchObject({ cloudRobots: false, activeMatch: { cloudRobots: false } });
  await store().startMatch({ mode: 'imp' }, true);
  expect(store().cloudRobots).toBe(false);
  store().setCloudRobots(true);
  expect(store().cloudRobots).toBe(false);
  await store().stepAI();
  expect(cloud).not.toHaveBeenCalled();
  expect(local.mock.calls.filter(args => args[7] === 'local')).toHaveLength(1);
});

it('runs selected reference and main models concurrently with isolated controller histories', async () => {
  let completeReference!: () => void;
  cloud.mockImplementation(async (obs, system, options) => {
    options.onRequest?.();
    expect(obs).not.toHaveProperty('initialHands');
    expect(obs).not.toHaveProperty('seed');
    expect(options.claimOffer).toBeUndefined();
    if (options.model === 'reference-model' && obs.seat === 'E') await new Promise<void>(resolve => { completeReference = resolve; });
    const reason = `${options.model} ${obs.seat}`;
    const publicCallMeaning = cloudBidPublicDescriptionAt([...obs.auction, { seat: obs.actingSeat, call: PASS }], obs.auction.length, system);
    return { action: PASS, reason, publicCallMeaning, history: { controller: obs.seat, messages: [{ role: 'assistant', content: reason }],
      phase: obs.phase, auctionLength: obs.auction.length, playPly: 0, completeTricks: 0, dummyRevealed: false,
      promiseSnapshots: { N: undefined, E: undefined, S: undefined, W: undefined } } };
  });
  store().setPaused(false);
  await store().startMatch({ mode: 'imp', assisted: true, mainRobotModel: 'main-model', referenceModel: 'reference-model' });
  await vi.waitFor(() => expect(completeReference).toBeTypeOf('function'));
  await store().stepAI();
  expect(store().game?.actions).toHaveLength(1);
  expect(store().activeMatch?.boards[0].reference?.actions).toHaveLength(1);
  expect(cloud.mock.calls.slice(0, 3).map(([, , options]) => [options.model, options.history])).toEqual([
    ['reference-model', null], ['reference-model', null], ['main-model', null],
  ]);
  completeReference();
  await vi.waitFor(() => expect(store().activeMatch?.boards[0].referenceScoreNS).toBe(0));
  expect(store().activeMatch?.boards[0].reference?.actions.map(action => action.robotDecision?.source)).toEqual(['cloud', 'cloud', 'cloud', 'cloud']);
  expect(store()).toMatchObject({ cloudRobotRequests: 1, referenceCloudRequests: 4 });
  const saved = decodeSession(localStorage.getItem(STORAGE_KEY)!);
  expect(saved.cloudRobot?.model).toBe('main-model');
  expect(saved.activeMatch?.referenceModel).toBe('reference-model');
  const board = saved.activeMatch!.boards[0];
  expect(board.imps).toBeNull();
  expect(board.mainExplanations?.[0]).toBe(recordedPublicCallMeaning(replay(board.main), 0));
  expect(board.referenceExplanations).toEqual(board.reference!.actions.map((_action, index) => recordedPublicCallMeaning(replay(board.reference!), index)));
  expect(board.referenceExplanations?.every(Boolean)).toBe(true);
  expect(await store().exportMatches()).not.toContain('reference-model N');
});

it('persists a reference failure and falls back only on explicit choice for this board', async () => {
  cloud.mockImplementation(async (_obs, _system, options) => {
    options.onRequest?.();
    throw new CloudError('network');
  });
  store().setPaused(false);
  await store().startMatch({ mode: 'imp', referenceModel: 'reference-model' }, false);
  await vi.waitFor(() => expect(store().referenceCloudBlocked).toBe(true));
  await store().stepAI();
  expect(cloud).toHaveBeenCalledTimes(1);
  expect(store().activeMatch?.boards[0].reference?.actions).toHaveLength(0);
  expect(decodeSession(localStorage.getItem(STORAGE_KEY)!).activeMatch?.boards[0].referenceCloudError).toBeTruthy();
  const id = store().activeMatch!.id;
  await store().archiveMatch();
  await store().resumeMatch(id);
  expect(store()).toMatchObject({ referenceCloudBlocked: true, referenceCloudRequests: 1 });
  store().retryReferenceCloud();
  await vi.waitFor(() => expect(store().referenceCloudBlocked && cloud.mock.calls.length).toBe(2));
  store().useLocalReferenceBoard();
  await vi.waitFor(() => expect(store().activeMatch?.boards[0].referenceScoreNS).toBe(0));
  expect(store()).toMatchObject({ referenceCloudBlocked: false, referenceCloudLocal: true, referenceCloudRequests: 2 });
  expect(store().activeMatch?.boards[0].reference?.actions.every(action => action.robotDecision?.source === 'local')).toBe(true);
  await store().stepAI();
  store().call(PASS);
  await store().stepAI();
  expect(store().activeMatch?.boards[0].imps).toBe(0);
  store().nextBoard();
  await vi.waitFor(() => expect(store().referenceCloudBlocked).toBe(true));
  expect(store()).toMatchObject({ referenceCloudLocal: false, referenceCloudRequests: 1, activeMatch: { currentBoard: 2, referenceModel: 'reference-model' } });
  expect(cloud).toHaveBeenCalledTimes(3);
});

it('uses reference AI for legal card choices, plays forced cards directly and ignores claim offers', async () => {
  cloud.mockImplementation(async (obs, _system, options) => {
    options.onRequest?.();
    expect(options.claimOffer).toBeUndefined();
    if (obs.phase === 'play') {
      expect(obs.legalCards.length).toBeGreaterThan(1);
      return { action: obs.legalCards[0].id, reason: '参考桌选牌', claim: { tricks: 1, line: '声称' } };
    }
    return { action: obs.auction.length === 0 ? bid : PASS, reason: '参考桌叫牌' };
  });
  store().setPaused(false);
  await store().startMatch({ mode: 'imp', referenceModel: 'reference-model' }, false);
  await vi.waitFor(() => expect(store().activeMatch?.boards[0].referenceScoreNS).not.toBeNull(), { timeout: 4_000 });
  const actions = store().activeMatch?.boards[0].reference?.actions ?? [];
  expect(actions.filter(action => action.kind === 'play')).toHaveLength(52);
  expect(actions.some(action => action.kind === 'claim')).toBe(false);
  expect(actions.filter(action => action.robotDecision?.source === 'cloud')).toHaveLength(store().referenceCloudRequests);
  expect(actions.filter(action => action.kind === 'play' && !action.robotDecision).length).toBeGreaterThanOrEqual(4);
  expect(actions.some(action => action.robotDecision?.controller === 'S')).toBe(true);
  expect(store().game?.actions).toHaveLength(0);
});

it('waits for the table route before calling the reference model after a cold browser load', async () => {
  await store().startMatch({ mode: 'imp', referenceModel: 'reference-model' }, false);
  expect(cloud).not.toHaveBeenCalled();
  cloud.mockImplementationOnce(async (_obs, _system, options) => {
    options.onRequest?.();
    return { action: PASS, reason: '参考桌恢复后叫牌' };
  });
  vi.stubGlobal('window', new EventTarget());
  vi.resetModules();
  const recovered = (await import('../src/controller/store')).useGame.getState;
  try {
    await vi.waitFor(() => expect(recovered().hydratingAI).toBe(false));
    expect(recovered().activeMatch?.referenceModel).toBe('reference-model');
    expect(cloud).not.toHaveBeenCalled();
    recovered().setPaused(false, false);
    await vi.waitFor(() => expect(cloud).toHaveBeenCalled());
  } finally { recovered().setPaused(true); }
});

it.each([true, false])('preserves match robot mode %s across boards and archival', async cloudRobots => {
  await store().startMatch({ mode: 'total' });
  store().setCloudRobots(cloudRobots);
  cloud.mockImplementation(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    return { action: PASS, reason: '本席不叫' };
  });
  await store().stepAI();
  await store().stepAI();
  store().call(PASS);
  await store().stepAI();
  expect(isFinished(store().game!)).toBe(true);
  store().nextBoard();
  expect(store()).toMatchObject({ cloudRobots, cloudRobotRequests: 0, activeMatch: { currentBoard: 2, cloudRobots } });
  await store().stepAI();
  expect(store().game?.actions[0].robotDecision?.source).toBe(cloudRobots ? 'cloud' : 'local');
  const id = store().activeMatch!.id;
  await store().archiveMatch();
  expect(await store().getMatch(id)).toMatchObject({ status: 'unfinished', cloudRobots });
  await store().resumeMatch(id);
  expect(store()).toMatchObject({ cloudRobots, activeMatch: { resumedFrom: id, cloudRobots } });
});

it('resumes older archives without a saved robot mode using local robots', async () => {
  const oldMatch = { ...createMatch('old-total', { mode: 'total' }, config), status: 'unfinished' };
  await store().importMatches(JSON.stringify({ format: 'bridgelab.matches', version: 1, matches: [oldMatch] }));
  await store().resumeMatch(oldMatch.id);
  expect(store()).toMatchObject({ cloudRobots: false, activeMatch: { resumedFrom: oldMatch.id } });
});

it('restores an interrupted cloud turn and a later failure on the same board, plus the request counter after explicit off', async () => {
  const before = store().game!;
  expect(decodeSession(encodeSession(store())).cloudRobot).toBeUndefined();
  let complete!: () => void;
  cloud.mockImplementationOnce(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    await new Promise<void>(resolve => { complete = resolve; });
    return { action: bid, reason: '页面已刷新' };
  });
  store().setCloudRobots(true);
  const pending = store().stepAI();
  expect(decodeSession(localStorage.getItem(STORAGE_KEY)!).cloudRobot).toEqual({ enabled: true, requests: 1 });
  store().setPaused(true);
  await pending;
  complete();

  vi.resetModules();
  const recovered = (await import('../src/controller/store')).useGame.getState;
  expect(recovered()).toMatchObject({ cloudRobots: true, cloudRobotRequests: 1, cloudRobotBlocked: false, thinking: false });
  expect(toRecord(recovered().game!)).toEqual(toRecord(before));
  const { CloudError: RecoveredCloudError } = await import('../src/ai/cloud-client');
  cloud.mockImplementationOnce(async (_obs, _system, { onRequest }) => {
    onRequest?.();
    throw new RecoveredCloudError('network');
  });
  await recovered().stepAI();
  expect(recovered().cloudRobotStatus).toContain('无法连接');

  vi.resetModules();
  const blocked = (await import('../src/controller/store')).useGame.getState;
  expect(blocked()).toMatchObject({ cloudRobots: true, cloudRobotRequests: 2, cloudRobotBlocked: true, thinking: false });
  expect(toRecord(blocked().game!)).toEqual(toRecord(before));
  await blocked().stepAI();
  expect(cloud).toHaveBeenCalledTimes(2);
  expect(local).not.toHaveBeenCalled();
  blocked().setCloudRobots(false);
  expect(decodeSession(localStorage.getItem(STORAGE_KEY)!).cloudRobot).toEqual({ enabled: false, requests: 2 });
  blocked().restart();
  expect(decodeSession(localStorage.getItem(STORAGE_KEY)!).cloudRobot).toBeUndefined();
});
