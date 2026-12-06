import { expect, test, type Page } from '@playwright/test';
import { applyCall, controllerFor, newGame, playCard } from '../../src/core/game';
import { legalCards } from '../../src/core/play';
import { PASS, type GameState } from '../../src/core/types';
import { emptySession, encodeSession, STORAGE_KEY } from '../../src/persistence/session';

function board(seed: string, humanDeclarer: boolean) {
  let state = newGame(1, seed);
  while (humanDeclarer && state.turn !== 'S') state = applyCall(state, state.turn, PASS);
  state = applyCall(state, state.turn, { kind: 'bid', level: 1, strain: 'NT' });
  for (let i = 0; i < 3; i++) state = applyCall(state, state.turn, PASS);
  return state;
}

const cards = (game: GameState) => legalCards(game.hands[game.turn], game.currentTrick);
const first = (game: GameState) => playCard(game, game.turn, cards(game)[0].id);

function positions() {
  let forced: GameState | undefined, ending: GameState | undefined;
  for (let seed = 1; seed <= 40 && (!forced || !ending); seed++) {
    for (const humanDeclarer of [false, true]) {
      let game = board(`v520-forced-e2e-${seed}`, humanDeclarer);
      while (game.phase === 'play') {
        const next = first(game);
        if (!ending && game.completedTricks.length === 12 && game.currentTrick.length === 0 && controllerFor(game) === 'S') ending = game;
        if (!forced && game.completedTricks.length < 11 && game.currentTrick.length < 3
          && controllerFor(game) !== 'S' && cards(game).length === 1
          && controllerFor(next) !== 'S' && cards(next).length > 1) forced = game;
        game = next;
      }
    }
  }
  if (!forced || !ending) throw new Error('Expected deterministic forced-card fixtures');
  return { forced, ending };
}

interface TurnRequest { playedDelta: [string, string][]; legalCards: { id: string }[] }

async function open(page: Page, game: GameState, requests: TurnRequest[]) {
  await page.clock.install({ time: new Date('2026-12-06T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-06T12:00:01Z'));
  await page.route('**/api/model/status', route => route.fulfill({ json: {
    ok: true, session: 'v520-verify',
    config: { baseUrl: 'https://api.openai.com/v1', model: 'offline-fixture', hasKey: true, remember: false },
  } }));
  await page.route('**/api/model/decide', route => {
    const messages = route.request().postDataJSON().messages;
    const latest = JSON.parse(messages.at(-1).content) as TurnRequest;
    requests.push(latest);
    return route.fulfill({ json: { ok: true, content: JSON.stringify({ action: latest.legalCards[0].id, reason: '选合法牌' }) } });
  });
  await page.route('**/forced-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('/forced-fixture');
  const session = { ...emptySession(), game, delay: 1100, cloudRobot: { enabled: true, requests: 0 } };
  await page.evaluate(({ key, data }) => localStorage.setItem(key, data),
    { key: STORAGE_KEY, data: encodeSession(session) });
  await page.goto('/#/table');
  await expect(page.getByTestId('app')).toHaveAttribute('data-phase', 'play');
  await expect.poll(() => page.evaluate(async () => {
    const names = await indexedDB.databases();
    return names.some(name => name.name === 'bridgelab.ai-game-sessions.v1');
  })).toBe(true);
}

async function count(page: Page) {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)!).current.actions.length, STORAGE_KEY);
}

test('waits the normal delay, records one forced card, and tells the next AI about the play', async ({ page }) => {
  const { forced } = positions();
  const requests: TurnRequest[] = [];
  await open(page, forced, requests);
  await page.clock.runFor(1000);
  expect(await count(page)).toBe(forced.actions.length);
  expect(requests).toHaveLength(0);
  await page.clock.runFor(500);
  await expect.poll(() => count(page)).toBe(forced.actions.length + 1);
  expect(requests).toHaveLength(0);
  await page.clock.runFor(1200);
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0].playedDelta).toContainEqual([forced.turn, cards(forced)[0].id]);
});

test('finishes all four final-trick cards after the configured intervals with zero cloud decisions', async ({ page }) => {
  const { ending } = positions();
  const requests: TurnRequest[] = [];
  await open(page, ending, requests);
  await page.clock.runFor(1000);
  expect(await count(page)).toBe(ending.actions.length);
  for (let i = 1; i <= 4; i++) {
    await page.clock.runFor(i === 1 ? 150 : 1100);
    await expect.poll(() => count(page)).toBe(ending.actions.length + i);
    await expect(page.getByTestId('app')).toHaveAttribute('data-actions', String(ending.actions.length + i));
    expect(requests).toHaveLength(0);
  }
  await expect(page.getByTestId('app')).toHaveAttribute('data-phase', 'complete');
});
