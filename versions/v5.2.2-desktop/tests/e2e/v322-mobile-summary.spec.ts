import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { applyClaim } from '../../src/core/game';
import { mobileLongAuction, mobilePlay } from '../fixtures/v322-mobile';
import { emptySession, encodeSession, STORAGE_KEY } from '../../src/persistence/session';

// Use the native candidate's actual override, not a desktop-only approximation.
const mobileCss = readFileSync(new URL('../../../v3.2.2-mobile/mobile-overrides/mobile.css', import.meta.url), 'utf8');
async function open(page: Page, game: ReturnType<typeof mobilePlay>) {
  const raw = encodeSession({ ...emptySession(), game, delay: 1100, playStrength: 'basic' });
  await page.addInitScript(({ key, raw, css }) => {
    localStorage.setItem(key, raw);
    addEventListener('DOMContentLoaded', () => { const style = document.createElement('style'); style.textContent = css; document.head.append(style); });
  }, { key: STORAGE_KEY, raw, css: mobileCss });
  await page.goto('/#/table');
  await expect(page.getByTestId('bridge-table')).toBeVisible();
}

async function targetLineFits(page: Page, declarerSide: 'NS' | 'EW') {
  const summary = page.getByTestId('trick-score');
  const track = summary.getByTestId('score-horizontal-bar');
  const target = track.getByTestId('score-target');
  await expect(summary.getByTestId('score-target-caption')).toHaveCount(0);
  await expect(summary.getByTestId('score-announcement')).toHaveCSS('clip-path', 'inset(50%)');
  await expect(track.locator(':scope > span')).toHaveCount(14);
  await expect(target).toBeVisible();
  await expect(target).toHaveAttribute('data-target', '9');
  const trackBox = (await track.boundingBox())!, targetBox = (await target.boundingBox())!;
  expect((targetBox.x + targetBox.width / 2 - trackBox.x) / trackBox.width).toBeCloseTo((declarerSide === 'NS' ? 9 : 4) / 13, 2);
  for (const meter of await summary.getByRole('meter').all()) {
    const box = (await meter.boundingBox())!;
    expect(box.y + box.height, 'target line covers a trick tally').toBeLessThanOrEqual(targetBox.y + .5);
  }
}

async function reviewButtonsFit(page: Page, landscape: boolean) {
  const main = page.locator('main');
  await main.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect.poll(() => main.evaluate(element => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop))).toBeLessThanOrEqual(1);
  const pane = (await main.boundingBox())!;
  const nav = (await page.getByRole('navigation', { name: '主导航' }).boundingBox())!;
  for (const name of ['叫牌记录', '上一墩']) {
    const button = page.getByRole('button', { name, exact: true });
    if (landscape) await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport({ ratio: .99 });
    const box = (await button.boundingBox())!;
    expect(box.y + box.height, `${name} extends below its scrolling main pane`).toBeLessThanOrEqual(pane.y + pane.height + .5);
    expect(box.y + box.height, `${name} is covered by the fixed navigation`).toBeLessThanOrEqual(nav.y + .5);
  }
}

for (const [width, height] of [[320, 568], [360, 800], [430, 932], [568, 320], [800, 360], [932, 430]]) {
  test(`phone summary and fixed navigation ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const game = mobilePlay('E', 2);
    await open(page, game);
    if (width === 320 && height === 568) {
      // Check before scrolling: an overfull west dummy must never rise into
      // the north seat's label row when a short portrait pane scrolls.
      const north = page.getByTestId('table-seat-N').locator(':scope > div').first();
      const west = page.getByTestId('table-seat-W').locator(':scope > div').first();
      await expect(north).toBeInViewport();
      await expect(west).toBeInViewport();
      const n = (await north.boundingBox())!, w = (await west.boundingBox())!;
      const overlapX = Math.min(n.x + n.width, w.x + w.width) - Math.max(n.x, w.x);
      const overlapY = Math.min(n.y + n.height, w.y + w.height) - Math.max(n.y, w.y);
      expect(overlapX > 0 && overlapY > 0, 'north and west seat labels overlap').toBe(false);
      await page.screenshot({ path: 'artifacts/v322-ui/play-initial-320x568.png' });
    }
    const summary = page.getByTestId('trick-score');
    await expect(summary.getByTestId('score-contract')).toHaveText('3NT XXE');
    await expect(summary.getByRole('meter', { name: /^南北/ })).toHaveAttribute('aria-valuenow', `${game.tricksWon.NS}`);
    await expect(summary.getByRole('meter', { name: /^东西/ })).toHaveAttribute('aria-valuenow', `${game.tricksWon.EW}`);
    await targetLineFits(page, 'EW');
    for (const locator of await page.getByTestId('bridge-table').locator('[data-card-count], [data-contract-summary]').all()) await expect(locator).toBeHidden();
    const hand = page.getByTestId('table-hand-S');
    const handBox = await hand.boundingBox(), scoreBox = await summary.boundingBox();
    const landscape = width > height;
    if (landscape) {
      const felt = (await page.getByTestId('table-felt').boundingBox())!;
      expect(scoreBox!.x).toBeGreaterThanOrEqual(felt.x + felt.width);
    } else {
      expect(scoreBox!.y).toBeGreaterThanOrEqual(handBox!.y + handBox!.height);
    }
    const nav = page.getByRole('navigation', { name: '主导航' });
    await expect(nav.getByRole('link')).toHaveCount(4);
    const before = await nav.boundingBox();
    await reviewButtonsFit(page, landscape);
    expect(await nav.boundingBox()).toEqual(before);
    expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const row = await hand.locator('button').evaluateAll(cards => cards.map(card => Math.round(card.getBoundingClientRect().top)));
    expect(new Set(row).size).toBe(1);
    await page.screenshot({ path: `artifacts/v322-ui/play-${width}x${height}.png` });
    if (width === 320 && height === 568) {
      // Match the actual short native WebView height as well as the fixture.
      await page.setViewportSize({ width: 320, height: 579 });
      await reviewButtonsFit(page, landscape);
      await page.screenshot({ path: 'artifacts/v322-ui/review-320x579.png' });
    }
  });
}

test('north-south declarer target line stays below trick tallies on short portrait and landscape phones', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page, mobilePlay('S', 2));
  for (const [width, height] of [[320, 568], [360, 800], [568, 320], [800, 360]]) {
    await page.setViewportSize({ width, height });
    await targetLineFits(page, 'NS');
    await reviewButtonsFit(page, width > height);
    await page.screenshot({ path: `artifacts/v322-ui/target-NS-${width}x${height}.png` });
  }
});

test('completed claim keeps one summary and review buttons on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const game = mobilePlay('S');
  await open(page, applyClaim(game, 'S', 9 - game.tricksWon.NS));
  await expect(page.getByTestId('trick-score')).toHaveAttribute('data-settled', 'true');
  const summary = page.getByTestId('trick-score');
  await expect(summary.getByTestId('score-contract')).toHaveText('3NTS');
  await expect(summary.getByRole('meter', { name: /^南北/ })).toHaveAttribute('aria-valuenow', '9');
  await expect(summary.getByRole('meter', { name: /^东西/ })).toHaveAttribute('aria-valuenow', '4');
  await targetLineFits(page, 'NS');
  for (const locator of await page.getByTestId('bridge-table').locator('[data-contract-summary]').all()) await expect(locator).toBeHidden();
});

test('long auction retains its full record and can scroll independently', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  await open(page, mobileLongAuction());
  const history = page.getByTestId('auction-history-scroll');
  await expect(history.locator('[data-explanation]')).toHaveCount(18);
  await history.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await expect(history.locator('[data-explanation]').first()).toBeInViewport();
});
