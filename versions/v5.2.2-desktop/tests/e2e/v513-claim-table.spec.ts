import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { deck } from '../../src/core/deal';
import { applyCall, controllerFor, newGameFromDeal, playCard } from '../../src/core/game';
import { legalCards } from '../../src/core/play';
import { PASS, type GameState, type Seat } from '../../src/core/types';
import { type SavedAISession, type SavedClaim } from '../../src/persistence/ai-session';
import { emptySession, encodeSession, STORAGE_KEY } from '../../src/persistence/session';
import { mobilePlay } from '../fixtures/v322-mobile';

const mobileCss = readFileSync(new URL('../../../v5.2.1-mobile/mobile-overrides/mobile.css', import.meta.url), 'utf8');

function atTurn(game: GameState, seat: Seat, maxCurrentCards = 3): GameState {
  while (game.phase === 'play' && (game.turn !== seat || game.currentTrick.length > maxCurrentCards)) {
    game = playCard(game, game.turn, legalCards(game.hands[game.turn], game.currentTrick)[0].id);
  }
  expect(game.phase).toBe('play');
  return game;
}

function offerAt(game: GameState, kind: 'claim' | 'concession'): SavedClaim {
  const remainingTricks = 13 - game.completedTricks.length;
  return {
    seat: controllerFor(game), sourceSeed: game.seed, sourceActions: game.actions.length, source: 'cloud', publicKey: '',
    tricks: kind === 'claim' ? remainingTricks : 0, remainingTricks, needsPartnerConsent: kind === 'concession',
    line: kind === 'claim' ? '兑现已经树立的长套赢墩。' : '未找到能拿墩的防守路线。',
    action: { kind: 'play', seat: game.turn, cardId: legalCards(game.hands[game.turn], game.currentTrick)[0].id },
  };
}

function humanControlsDummy(strain: 'S' | 'NT' = 'S') {
  const cards = deck();
  let game = newGameFromDeal(1, `claim-human-dummy-${strain}`, {
    N: cards.filter(card => card.suit === 'C'), E: cards.filter(card => card.suit === 'D'),
    S: cards.filter(card => card.suit === 'S'), W: cards.filter(card => card.suit === 'H'),
  }, 'S', 'None');
  game = applyCall(game, 'S', { kind: 'bid', level: 1, strain });
  for (let i = 0; i < 3; i++) game = applyCall(game, game.turn, PASS);
  return playCard(game, 'W', game.hands.W[0].id);
}

async function openTable(page: Page, game: GameState, claim?: SavedClaim) {
  await page.addInitScript(css => {
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.append(style);
    });
  }, mobileCss);
  await page.route('**/claim-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('/claim-fixture');
  const session = encodeSession({ ...emptySession(), game, delay: 1100 });
  const saved: SavedAISession = { version: 1, session, journal: { id: 'claim-ui-fixture', head: null, turns: [] }, claim };
  await page.evaluate(async ({ key, saved }) => {
    localStorage.setItem(key, saved.session);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('bridgelab.ai-game-sessions.v1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('sessions');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('sessions', 'readwrite');
      const store = transaction.objectStore('sessions');
      store.put(saved, saved.journal.id);
      store.put(saved.journal.id, 'active');
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
  }, { key: STORAGE_KEY, saved });
  await page.goto('/#/table');
  await expect(page.getByTestId('app')).toHaveAttribute('data-phase', 'play', { timeout: 60000 });
}

test('robot claim stays at the claimant seat on narrow Android and shrinks after rejection', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const base = atTurn(mobilePlay('E'), 'E', 2);
  const game = { ...base, claimExposure: { E: base.actions.length } };
  await openTable(page, game, offerAt(game, 'claim'));
  const panel = page.getByTestId('table-felt').getByTestId('table-claim');
  await expect(panel.getByRole('heading')).toHaveText('东家提出声称');
  await expect(panel).toContainText('兑现已经树立的长套赢墩。');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const east = page.getByTestId('table-seat-E').getByTestId('table-hand-E');
  await expect(east).toHaveAttribute('data-claim-exposed', 'true');
  await expect(east.locator('[data-card]')).toHaveCount(game.hands.E.length);
  await expect(page.getByTestId('bridge-table').locator('[data-claim-exposed]')).toHaveCount(1);
  await expect(page.getByTestId('table-seat-W').getByTestId('table-hand-W')).toHaveAttribute('data-layout', 'dummy');
  await expect(page.getByTestId('table-hand-N')).toHaveCount(0);

  const table = page.getByTestId('table-felt');
  const areas = await Promise.all([table, east, page.getByTestId('table-hand-W'), page.getByTestId('table-play-area'), panel].map(locator => locator.boundingBox()));
  const [felt, eastHand, westDummy, center, prompt] = areas.map(area => area!);
  expect(westDummy.x + westDummy.width).toBeLessThanOrEqual(center.x);
  expect(eastHand.x).toBeGreaterThanOrEqual(center.x + center.width);
  expect(eastHand.x + eastHand.width).toBeLessThanOrEqual(felt.x + felt.width);
  expect(prompt.y).toBeGreaterThanOrEqual(center.y + center.height);
  await expect(panel.getByRole('button', { name: '同意声称' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.screenshot({ path: info.outputPath('claim-android-320x568.png') });

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(panel.getByRole('button', { name: '同意声称' })).toBeInViewport();
  const desktopSeat = (await east.boundingBox())!;
  const desktopCenter = (await page.getByTestId('table-play-area').boundingBox())!;
  expect(desktopSeat.x).toBeGreaterThanOrEqual(desktopCenter.x + desktopCenter.width);
  await page.screenshot({ path: info.outputPath('claim-desktop-1440x900.png') });

  await panel.getByRole('button', { name: '不同意，继续打' }).click();
  await expect(panel).toHaveCount(0);
  await expect(east.locator('[data-card]')).toHaveCount(game.hands.E.length - 1);
  await expect(page.getByTestId('app')).toHaveAttribute('data-turn', 'S');
  await expect(page.getByTestId('table-seat-S').locator('button[data-card]:enabled').first()).toBeVisible();
});

test('defender concession gives the reason without exposing the defender hand', async ({ page }) => {
  const game = atTurn(mobilePlay('E'), 'N');
  await openTable(page, game, offerAt(game, 'concession'));
  const panel = page.getByTestId('table-felt').getByTestId('table-claim');
  await expect(panel.getByRole('heading')).toHaveText('北家提议让墩');
  await expect(panel).toContainText('未找到能拿墩的防守路线。');
  await expect(panel).toContainText('你是防守搭档');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('table-hand-N')).toHaveCount(0);
  await expect(page.getByTestId('bridge-table').locator('[data-claim-exposed]')).toHaveCount(0);
  await panel.getByRole('button', { name: '同意让墩' }).click();
  await expect(page.getByTestId('app')).toHaveAttribute('data-phase', 'complete');
  await expect(page.getByRole('dialog', { name: '本副结果' })).toBeVisible();
});

test('human draft cancels without exposure and commits the controller hand on a later DDS settlement', async ({ page }) => {
  const game = humanControlsDummy();
  await openTable(page, game);
  await page.getByText('牌局工具', { exact: true }).click();
  await page.getByRole('button', { name: '摊牌声称', exact: true }).click();
  const panel = page.getByTestId('table-felt').getByTestId('table-claim');
  await expect(panel.getByRole('heading')).toHaveText('南北方声称');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('table-hand-N')).toHaveAttribute('data-layout', 'dummy');
  await expect(page.getByTestId('bridge-table').locator('[data-claim-exposed]')).toHaveCount(0);
  await expect(page.getByTestId('bridge-table').locator('button[data-card]:enabled')).toHaveCount(0);
  const remaining = 13 - game.completedTricks.length;
  await panel.getByRole('button', { name: '声称少一墩' }).click();
  await expect(panel.getByLabel('南北方声称再得墩数')).toHaveText(`${remaining - 1} / ${remaining} 墩`);
  await panel.getByRole('button', { name: '继续打牌' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('app')).toHaveAttribute('data-actions', String(game.actions.length));
  await expect(page.getByTestId('table-hand-N').locator('button[data-card]:enabled').first()).toBeVisible();

  await page.getByText('牌局工具', { exact: true }).click();
  await page.getByRole('button', { name: '摊牌声称', exact: true }).click();
  await panel.getByRole('button', { name: '提交声称' }).click();
  await expect(page.getByRole('dialog', { name: '本副结果' })).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('app')).toHaveAttribute('data-actions', String(game.actions.length + 1));
  await expect(page.getByTestId('table-hand-S')).toHaveAttribute('data-claim-exposed', 'true');
  await expect(page.getByTestId('table-hand-N')).not.toHaveAttribute('data-claim-exposed', 'true');
  await page.getByRole('button', { name: '主桌逐墩分析', exact: true }).click();
  await expect(page.getByTestId('claim-analysis-cutoff')).toContainText('已出 1 张');
});

test('DDS rejection keeps the submitted hand exposed and resumes play on request', async ({ page }) => {
  const game = humanControlsDummy('NT');
  await openTable(page, game);
  await page.getByText('牌局工具', { exact: true }).click();
  await page.getByRole('button', { name: '摊牌声称', exact: true }).click();
  const panel = page.getByTestId('table-claim');
  await panel.getByRole('button', { name: '提交声称' }).click();
  await expect(panel.getByRole('alert')).toContainText('声称未成立', { timeout: 30000 });
  const south = page.getByTestId('table-hand-S');
  await expect(south).toHaveAttribute('data-claim-exposed', 'true');
  await panel.getByRole('button', { name: '继续打牌' }).click();
  await expect(panel).toHaveCount(0);
  await expect(south).toHaveAttribute('data-claim-exposed', 'true');
  await expect(page.getByTestId('app')).toHaveAttribute('data-actions', String(game.actions.length));
  await expect(page.getByTestId('table-hand-N').locator('button[data-card]:enabled').first()).toBeVisible();
});
