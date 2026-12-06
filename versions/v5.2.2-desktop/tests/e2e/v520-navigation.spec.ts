import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { deck } from '../../src/core/deal';
import { applyCall, controllerFor, newGame, newGameFromDeal, playCard } from '../../src/core/game';
import { legalCards } from '../../src/core/play';
import { PASS, type GameState } from '../../src/core/types';
import { emptySession, encodeSession, STORAGE_KEY } from '../../src/persistence/session';
import { LAN_SUPPORTED_AGREEMENTS, type RoomRequest, type RoomSnapshot } from '../../src/online/protocol';

const mobileCss = readFileSync(new URL('../../../v5.2.1-mobile/mobile-overrides/mobile.css', import.meta.url), 'utf8');

async function saveBoard(page: Page, game: GameState, cloudRobots = false) {
  const session = encodeSession({
    ...emptySession(), game, delay: 1100, cloudRobot: { enabled: cloudRobots, requests: 0 },
  });
  await page.route('**/navigation-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('/navigation-fixture');
  await page.evaluate(({ key, session }) => { localStorage.setItem(key, session); }, { key: STORAGE_KEY, session });
}

test('four main sections and nested routes stay usable at 320 px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(css => {
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.append(style);
    });
  }, mobileCss);
  let game = newGame(1, 'v520-navigation');
  while (game.turn !== 'S') game = applyCall(game, game.turn, PASS);
  await saveBoard(page, game);
  await page.goto('/#/table');

  const mainNav = page.getByRole('navigation', { name: '主导航', exact: true });
  const app = page.getByTestId('app');
  const active = mainNav.locator('[aria-current="page"]');
  const gameNav = page.getByRole('navigation', { name: '游戏导航', exact: true });
  const analysisNav = page.getByRole('navigation', { name: '分析导航', exact: true });
  await expect(mainNav.getByRole('link')).toHaveText(['学习', '游戏', '分析', '设置']);
  await expect(active).toHaveText('游戏');
  await expect(app).toHaveAttribute('data-controller', 'S');
  await expect(app).toHaveAttribute('data-actions', String(game.actions.length));

  await gameNav.getByRole('link', { name: '联机游戏' }).click();
  await expect(page).toHaveURL(/#\/online$/);
  await expect(gameNav.getByRole('link', { name: '联机游戏' })).toHaveAttribute('aria-current', 'page');
  await expect(active).toHaveText('游戏');

  await mainNav.getByRole('link', { name: '学习' }).click();
  await expect(page.getByRole('heading', { name: '桥牌教程', exact: true })).toBeVisible();
  await expect(active).toHaveText('学习');
  await page.goto('/#/learn/b01');
  await expect(page.getByRole('link', { name: '← 课程目录' })).toBeVisible();
  await expect(active).toHaveText('学习');

  await mainNav.getByRole('link', { name: '分析' }).click();
  await expect(page.getByTestId('personal-library')).toBeVisible();
  await analysisNav.getByRole('link', { name: '历史牌局' }).click();
  await expect(page.getByRole('heading', { name: '历史牌局', exact: true })).toBeVisible();
  await expect(active).toHaveText('分析');
  await page.goto('/#/history/unknown-match');
  await expect(page.getByText('未找到这场牌局。')).toBeVisible();
  await expect(analysisNav.getByRole('link', { name: '历史牌局' })).toHaveAttribute('aria-current', 'page');

  await mainNav.getByRole('link', { name: '设置' }).click();
  const settings = page.getByTestId('settings-page');
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(active).toHaveText('设置');
  await expect(settings.getByRole('heading', { level: 1 })).toHaveText('设置');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await settings.getByRole('button', { name: '四色花色' }).click();
  await settings.getByRole('button', { name: '大字 · 125%' }).click();
  await settings.getByRole('button', { name: '快速 · 0.25秒' }).click();
  await settings.getByRole('button', { name: 'AI 模型设置' }).click();
  await expect(page.getByRole('dialog', { name: 'AI 模型设置' })).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).last().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await settings.getByRole('heading', { name: '应用' }).scrollIntoViewIfNeeded();
  await expect(mainNav).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await mainNav.getByRole('link', { name: '游戏' }).click();
  await expect(page).toHaveURL(/#\/table$/);
  await expect(active).toHaveText('游戏');
  await expect(app).toHaveAttribute('data-controller', 'S');
  await expect(app).toHaveAttribute('data-actions', String(game.actions.length));
  await expect(mainNav).toBeInViewport({ ratio: 1 });
});

test('the final trick resumes after leaving the board and completes without a cloud request', async ({ page }) => {
  const cards = deck();
  let game = newGameFromDeal(1, 'v520-final-trick', {
    N: cards.filter(card => card.suit === 'C'), E: cards.filter(card => card.suit === 'D'),
    S: cards.filter(card => card.suit === 'S'), W: cards.filter(card => card.suit === 'H'),
  }, 'S', 'None');
  game = applyCall(game, 'S', { kind: 'bid', level: 1, strain: 'S' });
  for (let index = 0; index < 3; index++) game = applyCall(game, game.turn, PASS);
  while (game.completedTricks.length < 12) {
    game = playCard(game, game.turn, legalCards(game.hands[game.turn], game.currentTrick)[0].id);
  }
  expect(controllerFor(game)).toBe('S');
  let requests = 0;
  await page.route('**/api/model/**', route => {
    if (route.request().method() === 'POST') requests += 1;
    return route.abort();
  });
  await saveBoard(page, game, true);
  await page.goto('/#/settings');
  const app = page.getByTestId('app');
  const actionCount = game.actions.length;
  await expect(app).toHaveAttribute('data-actions', String(actionCount));
  const nav = page.getByRole('navigation', { name: '主导航', exact: true });
  await nav.getByRole('link', { name: '学习' }).click();
  await expect(page.getByRole('heading', { name: '桥牌教程', exact: true })).toBeVisible();
  await expect(app).toHaveAttribute('data-actions', String(actionCount));

  await nav.getByRole('link', { name: '游戏' }).click();
  await expect(app).toHaveAttribute('data-controller', 'S');
  await expect(app).toHaveAttribute('data-actions', String(actionCount));
  await expect(page.getByTestId('table-hint')).toBeDisabled();
  await expect(app).toHaveAttribute('data-phase', 'complete');
  await expect(app).toHaveAttribute('data-actions', String(actionCount + 4));
  await expect(page.getByRole('dialog', { name: '本副结果' })).toBeVisible();
  expect(requests).toBe(0);
});

test('the table back link opens the game home and continues the same board', async ({ page }) => {
  let game = newGame(1, 'v520-table-back');
  while (game.turn !== 'S') game = applyCall(game, game.turn, PASS);
  await saveBoard(page, game);
  await page.goto('/#/table');
  const app = page.getByTestId('app');
  const header = page.getByRole('banner');
  await expect(app).toHaveAttribute('data-actions', String(game.actions.length));
  await expect(header.getByRole('link', { name: '新牌局', exact: true })).toHaveCount(0);
  await header.getByRole('link', { name: '返回', exact: true }).click();
  await expect(page).toHaveURL(/#\/home$/);
  const home = page.getByTestId('home-page');
  await expect(home.getByRole('link', { name: '开始打牌' })).toHaveAttribute('href', '#/setup');
  await home.getByTestId('continue-match').click();
  await expect(page).toHaveURL(/#\/table$/);
  await expect(app).toHaveAttribute('data-actions', String(game.actions.length));
  await expect(app).toHaveAttribute('data-controller', 'S');
});

test('online back asks before leaving and exits the active guest room once', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const game = newGame(1, 'v520-lan-return');
  const snapshot: RoomSnapshot = {
    roomCode: 'T5AB2C', biddingSystem: 'two-over-one', agreementVersion: LAN_SUPPORTED_AGREEMENTS['two-over-one'],
    revision: 1, status: 'active', seat: 'S', board: game.board, dealer: game.dealer, vulnerability: game.vulnerability,
    phase: game.phase, auction: [], turn: game.turn, controller: game.turn, contract: null,
    dummyRevealed: false, currentTrick: [], completedTricks: [], tricksWon: { NS: 0, EW: 0 }, result: null,
    seats: { N: 'connected', E: 'connected', S: 'connected', W: 'connected' },
    readiness: { N: true, E: true, S: true, W: true },
    hand: game.hands.S, dummy: null, handCounts: { N: 13, E: 13, S: 13, W: 13 },
    legalCalls: [], legalCardIds: [], canNextBoard: false,
  };
  let leaveCount = 0;
  let completeLeave: () => void = () => {};
  const waitForLeave = new Promise<void>(resolve => { completeLeave = resolve; });
  await page.route('**/api/lan/capabilities', route => route.fulfill({ json: { canHost: false } }));
  await page.route('**/api/lan/connect', async route => {
    const { payload } = route.request().postDataJSON() as { payload: RoomRequest };
    if (payload.kind === 'join') return route.fulfill({ json: { ok: true, token: 'fixture-guest-token', snapshot } });
    if (payload.kind === 'leave') {
      leaveCount += 1;
      await waitForLeave;
    }
    return route.fulfill({ json: { ok: true, snapshot } });
  });

  try {
    await page.goto('/#/online');
    const header = page.getByRole('banner');
    await header.getByRole('link', { name: '返回', exact: true }).click();
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await header.getByRole('link', { name: '联机游戏' }).click();

    await page.getByLabel('房主地址').fill('192.168.1.8:51894');
    await page.getByLabel('房间码').fill(snapshot.roomCode);
    await page.getByRole('button', { name: '加入房间' }).click();
    await expect(page.getByTestId('lan-bridge-table')).toBeVisible();
    const back = header.getByRole('button', { name: '返回', exact: true });
    await back.click();
    const confirmBack = page.getByRole('dialog', { name: '返回将退出当前房间。' });
    await expect(confirmBack.getByRole('button', { name: '继续游戏' })).toBeFocused();
    await confirmBack.getByRole('button', { name: '继续游戏' }).click();
    await expect(page).toHaveURL(/#\/online$/);
    await expect(page.getByTestId('lan-bridge-table')).toBeVisible();
    expect(leaveCount).toBe(0);

    await page.getByText(/^房间信息/).click();
    await page.getByRole('button', { name: '离开房间', exact: true }).click();
    const confirmExit = page.getByRole('dialog', { name: '退出当前房间', exact: true });
    await confirmExit.getByRole('button', { name: '继续游戏' }).click();
    expect(leaveCount).toBe(0);

    await back.click();
    await confirmBack.getByRole('button', { name: '退出房间' }).click();
    await expect(confirmBack.getByRole('button', { name: '正在退出…' })).toBeDisabled();
    await expect(page).toHaveURL(/#\/online$/);
    await expect.poll(() => leaveCount).toBe(1);
    completeLeave();
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(leaveCount).toBe(1);
    expect(await page.evaluate(() => sessionStorage.getItem('bridgelab.v3.lan.session'))).toBeNull();
  } finally {
    completeLeave();
  }
});

test('online host back warns that the room closes and waits for the host stop', async ({ page }) => {
  let stops = 0;
  await page.route('**/api/lan/capabilities', route => route.fulfill({ json: { canHost: true } }));
  await page.route('**/api/lan/start', route => route.fulfill({ json: { address: '192.168.1.8', port: 51894 } }));
  await page.route('**/api/lan/poll', route => route.fulfill({ json: {} }));
  await page.route('**/api/lan/stop', route => {
    stops += 1;
    return route.fulfill({ json: {} });
  });
  await page.goto('/#/online');
  await page.getByRole('button', { name: '创建房间', exact: true }).click();
  await expect(page.getByRole('region', { name: '房间信息', exact: true })).toBeVisible();
  const back = page.getByRole('banner').getByRole('button', { name: '返回', exact: true });
  const warning = page.getByRole('dialog', { name: '返回将关闭当前房间，其他玩家也会离开。' });
  await back.click();
  await warning.getByRole('button', { name: '继续游戏' }).click();
  await expect(page).toHaveURL(/#\/online$/);
  expect(stops).toBe(0);

  await back.click();
  await warning.getByRole('button', { name: '退出房间' }).click();
  await expect(page).toHaveURL(/#\/home$/);
  expect(stops).toBe(1);
});
