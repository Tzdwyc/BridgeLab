import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { saveCloudConfig } from '../src/ai/cloud-client';
import { migrationReady, useGame } from '../src/controller/store';
import { applyCall, controllerFor, newGame, newGameFromDeal, playCard } from '../src/core/game';
import { legalCards } from '../src/core/play';
import { PASS, type Call, type GameState, type Seat } from '../src/core/types';
import { emptySession, STORAGE_KEY } from '../src/persistence/session';

const openNT: Call = { kind: 'bid', level: 1, strain: 'NT' };
const store = useGame.getState;
const seed = 'local-only-seat-history-fixture';
const modelConfig = {
  baseUrl: 'https://seat-history-fixture.invalid/v1', model: 'offline-fixture',
  remember: false, reasoningEffort: 'high',
} as const;

interface Message { role: string; content: string }
interface DecisionPrompt {
  decisionCard: { factsNow: { hand: string[]; dummy?: { seat: Seat; cards: string[] } | null } };
  controller: Seat;
  actingSeat: Seat;
  phase: GameState['phase'];
  playPly: number;
  ownHand?: { atPly: number; cards: string[] };
  auctionDelta?: [Seat, string, ...unknown[]][];
  playedDelta?: [Seat, string][];
  trickWinnersDelta?: Seat[];
  dummyRevealed?: { seat: Seat; atPly: number; cards: string[] };
  legalCalls?: { id: string }[];
  legalCards?: { id: string }[];
  requiredReplies?: string[];
}
interface RequestRecord { body: string; messages: Message[]; prompt: DecisionPrompt; signal: AbortSignal | undefined }

function userPrompt(messages: readonly Message[]): DecisionPrompt {
  for (const message of messages.slice().reverse()) {
    if (message.role !== 'user' || !message.content.startsWith('{')) continue;
    const value: unknown = JSON.parse(message.content);
    if (value && typeof value === 'object' && 'decisionCard' in value && 'controller' in value) {
      return value as DecisionPrompt;
    }
  }
  throw new Error('No seat decision JSON in robot payload');
}

let requests: RequestRecord[];
let respond: (request: RequestRecord, index: number) => Response | Promise<Response>;
let statusConfig: { reasoningEffort: 'high' | 'medium' | 'low'; reasoningApplies: boolean };
let statusDelay: number;

function expectedAction(prompt: DecisionPrompt): string {
  if (prompt.legalCards) return prompt.legalCards[0].id;
  if (prompt.requiredReplies?.length) return prompt.requiredReplies[0];
  return prompt.controller === 'N' && prompt.legalCalls?.some(call => call.id === '1NT') ? '1NT' : 'pass';
}

function reasonFor(index: number): string { return `离线牌局已验证选择 ${index}`; }
function planFor(index: number): string { return `离线牌局后续计划 ${index}`; }
function callId(call: Call): string { return call.kind === 'bid' ? `${call.level}${call.strain}` : call.kind; }

function replyContent(request: RequestRecord, index: number): string {
  return JSON.stringify({ action: expectedAction(request.prompt),
    reason: ` ${reasonFor(index)} `, ...(request.prompt.legalCards ? { plan: planFor(index) } : {}),
  });
}

function validReply(request: RequestRecord, index: number): Response {
  return Response.json({ ok: true, content: replyContent(request, index),
    usage: { inputTokens: 10, outputTokens: 2, cachedTokens: 0 } });
}

function latestRequest(): RequestRecord {
  const record = requests.at(-1);
  if (!record) throw new Error('Expected a robot request');
  return record;
}

function enableFor(game: GameState): void {
  store().setCloudRobots(false);
  if (store().game) store().restart();
  useGame.setState({ ...emptySession(), game, gameSystem: 'sayc', activeMatch: null, paused: false, thinking: false,
    cloudRobots: false, cloudRobotStatus: null, cloudRobotBlocked: false, cloudRobotCanUseLocal: false, cloudRobotRequests: 0,
    referenceThinking: false, pendingRobotClaim: null, trickPause: null });
  store().setCloudRobots(true);
}

async function stepPosition(): Promise<RequestRecord | undefined> {
  const before = store().game!;
  const count = requests.length;
  useGame.setState({ trickPause: null });
  await store().stepAI();
  expect(store().cloudRobotStatus).toBeNull();
  expect(store().game!.actions).toHaveLength(before.actions.length + 1);
  return requests.length > count ? latestRequest() : undefined;
}

async function step(): Promise<RequestRecord> {
  const request = await stepPosition();
  if (!request) throw new Error('Expected a robot request');
  return request;
}

async function openingLead(): Promise<void> {
  await step(); // N opens 1NT.
  await step(); // E passes.
  store().call(PASS); // Human S passes.
  await step(); // W passes. N becomes declarer and E leads.
  expect(store().game).toMatchObject({ phase: 'play', turn: 'E', contract: { declarer: 'N', dummy: 'S' } });
}

function playPosition(game: GameState): GameState {
  let position = applyCall(game, game.turn, openNT);
  for (let i = 0; i < 3; i++) position = applyCall(position, position.turn, PASS);
  return position;
}

function hiddenSwap(game: GameState, left: Seat, right: Seat, leftIndex = 0): GameState {
  const hands = structuredClone(game.initialHands);
  [hands[left][leftIndex], hands[right][0]] = [hands[right][0], hands[left][leftIndex]];
  expect(hands[left]).not.toEqual(game.initialHands[left]);
  expect(hands[right]).not.toEqual(game.initialHands[right]);
  return newGameFromDeal(game.board, game.seed, hands, game.dealer, game.vulnerability);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(async () => {
  await migrationReady;
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('indexedDB', undefined);
  requests = [];
  respond = validReply;
  statusConfig = { reasoningEffort: 'high', reasoningApplies: true };
  statusDelay = 0;
  // Replace only the transport. A route omitted by this fixture cannot reach any real service.
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    if (path === '/api/model/status') {
      if (statusDelay) await new Promise(resolve => setTimeout(resolve, statusDelay));
      return Response.json({ ok: true, session: 'test-session',
        config: { ...modelConfig, hasKey: true, remember: true, ...statusConfig } });
    }
    if (path === '/api/model/config') return Response.json({ ok: true,
      config: { ...modelConfig, ...JSON.parse(String(init.body)), hasKey: true, reasoningApplies: true } });
    if (path !== '/api/model/decide') throw new Error('Unexpected request ' + path);
    const body = String(init.body);
    const { messages }: { messages: Message[] } = JSON.parse(body);
    const record = { body, messages, prompt: userPrompt(messages), signal: init.signal ?? undefined };
    requests.push(record);
    return respond(record, requests.length - 1);
  }));
  enableFor(newGame(1, seed));
});

afterEach(() => {
  store().setPaused(true);
  store().setCloudRobots(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('runs a full board through the real cloud request path with one append-only transcript per controller', async () => {
  const previous = new Map<Seat, { request: RequestRecord; index: number; game: GameState }>();
  const seenDummy = new Set<Seat>();
  const forcedPlys: number[] = [];
  let forcedPlayReachedPriorHistory = false;
  let dummyActors = 0;
  for (let index = 0; index < 56; index++) {
    const game = store().game!;
    const controller = controllerFor(game);
    if (controller === 'S') {
      expect(game.phase).toBe('auction');
      store().call(PASS);
      continue;
    }
    const request = await stepPosition();
    if (!request) {
      expect(game.phase).toBe('play');
      const cards = legalCards(game.hands[game.turn], game.currentTrick);
      expect(cards).toHaveLength(1);
      expect(store().game!.actions.at(-1)).toEqual({ kind: 'play', seat: game.turn, cardId: cards[0].id });
      forcedPlys.push(index - game.auction.length);
      continue;
    }
    const prompt = request.prompt;
    const prior = previous.get(controller);
    expect(prompt).toMatchObject({ controller, actingSeat: game.turn });
    expect(request.messages[0].role).toBe('system');
    expect(request.messages.slice(1).map(message => message.role)).toEqual(
      Array.from({ length: request.messages.length - 1 }, (_, i) => i % 2 === 0 ? 'user' : 'assistant'),
    );
    expect(request.messages.at(-1)?.role).toBe('user');
    if (prior) {
      const old = prior.request.messages;
      expect(request.messages).toHaveLength(old.length + 2);
      expect(request.messages.slice(0, old.length)).toEqual(old);
      expect(request.messages[old.length].content).toBe(replyContent(prior.request, prior.index));
      expect(prompt.ownHand).toBeUndefined();
    } else {
      expect(request.messages).toHaveLength(2);
      expect(prompt.ownHand?.cards.slice().sort()).toEqual(game.hands[controller].map(card => card.id).sort());
      expect(prompt.ownHand?.atPly).toBe(prompt.playPly);
    }
    for (const [other, old] of previous) {
      if (other === controller) continue;
      expect(request.messages.some(message => message.content.includes(JSON.stringify(` ${reasonFor(old.index)} `)))).toBe(false);
      expect(request.messages.some(message => message.content.includes(JSON.stringify(planFor(old.index))))).toBe(false);
    }
    expect(request.body).not.toContain(seed);
    const auction = game.auction.slice(prior?.game.auction.length ?? 0).map(({ seat, call }) => [seat, callId(call)]);
    expect(prompt.auctionDelta?.map(row => row.slice(0, 2)) ?? []).toEqual(auction);
    const played = game.actions.flatMap(action => action.kind === 'play' ? [[action.seat, action.cardId]] : []);
    expect(prompt.playPly).toBe(played.length);
    expect(prompt.decisionCard.factsNow.hand.slice().sort()).toEqual(game.hands[controller].map(card => card.id).sort());
    expect(prompt.playedDelta ?? []).toEqual(played.slice(prior?.request.prompt.playPly ?? 0));
    if (prior && forcedPlys.some(ply => ply >= prior.request.prompt.playPly && ply < prompt.playPly)) {
      forcedPlayReachedPriorHistory = true;
    }
    expect(prompt.trickWinnersDelta ?? []).toEqual(
      game.completedTricks.slice(prior?.game.completedTricks.length ?? 0).map(trick => trick.winner),
    );
    if (game.dummyRevealed && game.contract && !seenDummy.has(controller)) {
      const dummy = game.contract.dummy;
      expect(prompt.dummyRevealed).toMatchObject({ seat: dummy, atPly: played.length });
      expect(prompt.dummyRevealed?.cards.slice().sort()).toEqual(game.hands[dummy].map(card => card.id).sort());
      seenDummy.add(controller);
    } else {
      expect(prompt.dummyRevealed).toBeUndefined();
    }
    if (game.dummyRevealed && game.contract)
      expect(prompt.decisionCard.factsNow.dummy?.cards.slice().sort()).toEqual(game.hands[game.contract.dummy].map(card => card.id).sort());
    if (game.phase === 'play') {
      expect(prompt.legalCards?.map(card => card.id).sort()).toEqual(
        legalCards(game.hands[game.turn], game.currentTrick).map(card => card.id).sort(),
      );
      if (game.turn === game.contract?.dummy) {
        expect(controller).toBe('N');
        expect(prior).toBeDefined();
        dummyActors++;
      }
    }
    const requestIndex = requests.length - 1;
    expect(store().game!.actions.at(-1)?.robotDecision).toEqual({ source: 'cloud', controller,
      ...(game.phase === 'play' && { reason: reasonFor(requestIndex) }) });
    previous.set(controller, { request, index: requestIndex, game });
  }
  expect(store().game).toMatchObject({ phase: 'complete', completedTricks: { length: 13 } });
  expect(store().game!.actions.filter(action => action.kind === 'play')).toHaveLength(52);
  expect(forcedPlys.slice(-4)).toEqual([48, 49, 50, 51]);
  expect(forcedPlayReachedPriorHistory).toBe(true);
  expect(requests).toHaveLength(55 - forcedPlys.length);
  expect(dummyActors).toBeGreaterThan(0);
  expect(dummyActors).toBeLessThan(13);
  expect([...previous.keys()].sort()).toEqual(['E', 'N', 'W']);
  expect([...seenDummy].sort()).toEqual(['E', 'N', 'W']);
  const persisted = localStorage.getItem(STORAGE_KEY)!;
  expect(persisted).not.toContain('decisionCard');
  expect(persisted).not.toContain(reasonFor(0));
  expect(persisted).not.toContain(planFor(4));
});

it('keeps unseen cards out of the wire payload during bidding, opening lead and play', async () => {
  const game = newGame(1, seed);
  const exact = async (position: GameState) => {
    enableFor(position);
    return (await step()).body;
  };
  expect(await exact(game)).toBe(await exact(hiddenSwap(game, 'E', 'W')));
  expect(await exact(playPosition(game))).toBe(await exact(playPosition(hiddenSwap(game, 'N', 'S'))));

  const afterLead = (initial: GameState) => {
    const open = playPosition(initial);
    return playCard(open, open.turn, legalCards(open.hands[open.turn], open.currentTrick)[0].id);
  };
  const actual = afterLead(game);
  const changed = afterLead(hiddenSwap(game, 'E', 'W', 1));
  // After the lead, the visible cards belong to N and S. Swap only unplayed E/W cards.
  expect(changed.currentTrick).toEqual(actual.currentTrick);
  expect(await exact(actual)).toBe(await exact(changed));
  const blind = JSON.parse(await exact(playPosition(game))).messages as Message[];
  const visible = userPrompt(JSON.parse(await exact(actual)).messages);
  expect(userPrompt(blind).dummyRevealed).toBeFalsy();
  expect(visible.dummyRevealed).toBeTruthy();
});

it('retries the unchanged branch without recording malformed or failed responses', async () => {
  await openingLead();
  respond = () => Response.json({ ok: false, code: 'network' });
  const before = store().game;
  await store().stepAI();
  const failed = latestRequest();
  expect(store().game).toBe(before);
  expect(store().cloudRobotBlocked).toBe(true);
  respond = validReply;
  await store().retryCloudRobot();
  expect(latestRequest().body).toBe(failed.body);
  const accepted = latestRequest();

  let correction = false;
  respond = (request, index) => {
    if (request.prompt.controller === 'E' && !correction) {
      correction = true;
      return Response.json({ ok: true, content: '{"action":"fixture-invalid-action","reason":"fixture-invalid-reason"}' });
    }
    return validReply(request, index);
  };
  for (let i = 0; i < 8 && !correction; i++) await stepPosition();
  expect(correction).toBe(true);
  expect(requests.at(-2)?.prompt.controller).toBe('E');
  expect(latestRequest().prompt.controller).toBe('E');
  expect(latestRequest().messages.slice(0, accepted.messages.length)).toEqual(accepted.messages);
  const corrected = latestRequest();
  const correctedIndex = requests.length - 1;
  for (let i = 0; i < 12; i++) {
    if ((await stepPosition())?.prompt.controller === 'E') break;
  }
  expect(latestRequest().prompt.controller).toBe('E');
  expect(latestRequest()).not.toBe(corrected);
  expect(latestRequest().messages.filter(message => message.role === 'assistant').at(-1)?.content).toContain(reasonFor(correctedIndex));
  expect(latestRequest().body).not.toMatch(/fixture-invalid-action|fixture-invalid-reason/);
});

it('restores earlier transcript branches on undo and ignores an outstanding pre-undo response', async () => {
  await step();
  await step();
  store().call(PASS);
  const started = deferred<RequestRecord>();
  const delayed = deferred<Response>();
  respond = request => { started.resolve(request); return delayed.promise; };
  const turn = store().stepAI();
  const stale = await started.promise;
  expect(stale.prompt.controller).toBe('W');
  store().undoDecision();
  await turn;
  expect(stale.signal?.aborted).toBe(true);
  expect(store().game).toMatchObject({ turn: 'S', actions: { length: 2 } });
  delayed.resolve(validReply(stale, requests.length - 1));
  await Promise.resolve();
  expect(store().game).toMatchObject({ turn: 'S', actions: { length: 2 } });
  respond = validReply;
  store().call(PASS);
  await step();
  const lead = await step();
  expect(lead.prompt).toMatchObject({ controller: 'E', actingSeat: 'E' });
  expect(lead.messages).toHaveLength(4);
  expect(lead.body).toContain(reasonFor(1));
});

it.each(['toggle', 'restart', 'config'] as const)('uses the matching history after %s', async change => {
  await openingLead();
  if (change === 'toggle') {
    store().setCloudRobots(false);
    store().setCloudRobots(true);
  } else if (change === 'restart') {
    store().restart();
    expect(store().game).toMatchObject({ board: 1, seed, actions: { length: 0 } });
    expect(store().cloudRobots).toBe(true);
  } else {
    await saveCloudConfig({ ...modelConfig, model: 'offline-fixture-next' });
  }
  const next = await step();
  expect(next.messages).toHaveLength(change === 'restart' ? 2 : 4);
  expect(next.prompt.controller).toBe(change === 'restart' ? 'N' : 'E');
  if (change === 'restart') expect(next.body).not.toContain(reasonFor(1));
  else expect(next.body).toContain(reasonFor(1));
});

it('discards a late answer from the previous model configuration', async () => {
  await openingLead();
  const started = deferred<RequestRecord>();
  const delayed = deferred<Response>();
  let staleIndex: number;
  respond = (request, index) => { staleIndex = index; started.resolve(request); return delayed.promise; };
  const before = store().game;
  const pending = store().stepAI();
  const stale = await started.promise;
  await saveCloudConfig({ ...modelConfig, model: 'offline-fixture-changed-in-flight' });
  delayed.resolve(validReply(stale, staleIndex!));
  await pending;
  expect(store().game).toBe(before);
  expect(store()).toMatchObject({ thinking: false, cloudRobotBlocked: false });
  respond = validReply;
  const fresh = await step();
  expect(fresh.messages).toHaveLength(4);
  expect(fresh.body).not.toContain(reasonFor(staleIndex!));
});

it('resumes the board after a reload with the original transcript', async () => {
  await openingLead();
  const oldStore = store();
  vi.resetModules();
  const reloaded = await import('../src/controller/store');
  await reloaded.migrationReady;
  try {
    expect(reloaded.useGame.getState()).toMatchObject({ cloudRobots: true, cloudRobotRequests: 3,
      game: { board: 1, seed, turn: 'E', actions: { length: 4 } } });
    await reloaded.useGame.getState().stepAI();
    expect(reloaded.useGame.getState().game?.actions).toHaveLength(5);
    expect(latestRequest().messages).toHaveLength(4);
    expect(latestRequest().body).toContain(reasonFor(1));
  } finally {
    reloaded.useGame.getState().setPaused(true);
    oldStore.setPaused(true);
  }
});

it.each([
  ['auction', 'high', true],
  ['play', 'high', true],
  ['auction', 'medium', true],
  ['play', 'low', true],
  ['auction', 'high', false],
] as const)('accepts a slow first %s turn after restoring %s config (reasoning applies: %s)',
  async (phase, reasoningEffort, reasoningApplies) => {
    const game = newGame(1, seed);
    enableFor(phase === 'play' ? playPosition(game) : game);
    const oldStore = store();
    vi.resetModules();
    const reloaded = await import('../src/controller/store');
    await reloaded.migrationReady;
    const current = reloaded.useGame.getState;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    statusConfig = { reasoningEffort, reasoningApplies };
    statusDelay = 1_000;
    let reply!: () => void;
    respond = (request, index) => new Promise(resolve => {
      reply = () => resolve(validReply(request, index));
    });
    try {
      const before = current().game;
      expect(current()).toMatchObject({ cloudRobots: true, cloudRobotRequests: 0 });
      const turn = current().stepAI();
      await vi.advanceTimersByTimeAsync(999);
      expect(requests).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(119_001);
      expect(requests).toHaveLength(1);
      expect(JSON.parse(latestRequest().body).purpose).toBe('robot');
      expect(current()).toMatchObject({ thinking: true, cloudRobotCanUseLocal: true, cloudRobotBlocked: false });
      expect(latestRequest().signal?.aborted).toBe(false);
      expect(current().game).toBe(before);
      reply();
      await turn;
      expect(current().game?.actions).toHaveLength(before!.actions.length + 1);
      expect(current()).toMatchObject({ thinking: false, cloudRobotCanUseLocal: false, cloudRobotStatus: null });
    } finally {
      current().setPaused(true);
      oldStore.setPaused(true);
    }
  });

it('keeps a correction pending past 60 seconds and accepts its answer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const first = deferred<Response>();
  const correction = deferred<Response>();
  respond = (_request, index) => index === 0 ? first.promise : correction.promise;
  const before = store().game;
  const turn = store().stepAI();
  await vi.advanceTimersByTimeAsync(59_000);
  expect(requests).toHaveLength(1);
  first.resolve(Response.json({ ok: true, content: '{"action":"invalid","reason":"requires correction"}' }));
  await vi.advanceTimersByTimeAsync(999);
  expect(requests).toHaveLength(2);
  expect(store()).toMatchObject({ thinking: true, cloudRobotCanUseLocal: false });
  await vi.advanceTimersByTimeAsync(1);
  expect(store()).toMatchObject({ thinking: true, cloudRobotCanUseLocal: true, cloudRobotBlocked: false });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(latestRequest().signal?.aborted).toBe(false);
  expect(store().game).toBe(before);
  correction.resolve(validReply(latestRequest(), 1));
  await turn;
  expect(store().game?.actions).toHaveLength(before!.actions.length + 1);
  expect(store().game?.actions.at(-1)?.robotDecision).toEqual({ source: 'cloud', controller: 'N' });
  expect(store()).toMatchObject({ thinking: false, cloudRobotCanUseLocal: false, cloudRobotStatus: null });
});
