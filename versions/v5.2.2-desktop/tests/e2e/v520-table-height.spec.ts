import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mobileLongAuction, mobilePlay } from '../fixtures/v322-mobile';
import { emptySession, encodeSession, STORAGE_KEY } from '../../src/persistence/session';

const mobileCss = readFileSync(process.env.BRIDGELAB_LAYOUT_TEST_CSS ?? new URL('../../../v5.2.0-mobile/mobile-overrides/mobile.css', import.meta.url), 'utf8');
const sizes = [[320, 568], [390, 844], [412, 915]] as const;

async function openTable(page: Page, game: ReturnType<typeof mobilePlay>) {
  const raw = encodeSession({ ...emptySession(), game, delay: 1100 });
  await page.addInitScript(({ key, raw, css }) => {
    localStorage.setItem(key, raw);
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.append(style);
    });
  }, { key: STORAGE_KEY, raw, css: mobileCss });
  await page.goto('/#/table');
  await expect(page.getByTestId('bridge-table')).toBeVisible();
}

async function measure(page: Page) {
  return page.evaluate(() => {
    const app = document.querySelector('[data-testid="app"]')!;
    const main = app.querySelector('main')!;
    const size = (selector: string) => {
      const element = app.querySelector(selector);
      if (!element) return null;
      const { top, bottom, width, height } = element.getBoundingClientRect();
      return { top, bottom, height, width, clientHeight: element.clientHeight, scrollHeight: element.scrollHeight };
    };
    return {
      scrollTop: main.scrollTop,
      page: size('main'), nav: size('nav[aria-label="主导航"]'), table: size('[data-testid="bridge-table"]'),
      felt: size('[data-testid="table-felt"]'), review: size('[data-testid="table-review-controls"]'),
      history: size('[data-testid="persistent-auction-history"]'), record: size('[data-testid="auction-history-scroll"]'),
      bidding: size('section[aria-label="叫牌框"]'), bid: size('button[aria-label="选择 1 阶"]'),
    };
  });
}

async function recordLayout(info: TestInfo, name: string, layout: Awaited<ReturnType<typeof measure>>) {
  const path = info.outputPath(`${name}.json`);
  writeFileSync(path, JSON.stringify(layout, null, 2));
  await info.attach(name, { contentType: 'application/json', path });
}

for (const [width, height] of sizes) {
  test(`portrait auction leaves room for records and calls at ${width}×${height}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    const game = mobileLongAuction();
    await openTable(page, game);
    const nav = page.getByRole('navigation', { name: '主导航' });
    const history = page.getByTestId('auction-history-scroll');
    await expect(history.locator('[data-explanation]')).toHaveCount(game.auction.length);
    await history.evaluate(element => { element.scrollTop = 0; });
    const layout = await measure(page);
    await recordLayout(info, 'initial-geometry', layout);
    if (width === 390) await page.screenshot({ path: info.outputPath('auction-390x844.png') });
    expect(layout.record!.clientHeight).toBeGreaterThanOrEqual(width === 320 ? 85 : 135);
    if (width === 320) expect(layout.record!.scrollHeight).toBeGreaterThan(layout.record!.clientHeight);
    expect(layout.bid!.height).toBeGreaterThanOrEqual(44);
    const initialNav = await nav.boundingBox();
    const pass = page.getByRole('button', { name: '不叫 Pass' });
    if (width === 320) await page.locator('main').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(pass).toBeInViewport({ ratio: .98 });
    await expect(nav).toBeInViewport({ ratio: 1 });
    expect(await nav.boundingBox()).toEqual(initialNav);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });

  test(`portrait play fills the available height at ${width}×${height}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await openTable(page, mobilePlay('E', 2));
    const nav = page.getByRole('navigation', { name: '主导航' });
    const layout = await measure(page);
    await recordLayout(info, 'initial-geometry', layout);
    if (width === 390) await page.screenshot({ path: info.outputPath('play-390x844.png') });
    const initialNav = await nav.boundingBox();
    if (width === 320) await page.locator('main').evaluate(element => { element.scrollTop = element.scrollHeight; });
    for (const name of ['叫牌记录', '上一墩']) {
      const button = page.getByRole('button', { name, exact: true });
      await expect(button).toBeInViewport({ ratio: .98 });
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    const visible = await measure(page);
    await recordLayout(info, 'visible-geometry', visible);
    expect(visible.review!.bottom).toBeLessThanOrEqual(visible.nav!.top + .5);
    expect(visible.nav!.top - visible.review!.bottom).toBeLessThanOrEqual(10);
    expect(await nav.boundingBox()).toEqual(initialNav);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.getByRole('button', { name: '上一墩', exact: true }).click();
    const review = page.getByRole('dialog', { name: '上一墩' });
    await expect(review).toBeVisible();
    await review.getByRole('button', { name: '关闭记录' }).click();
    await expect(review).toHaveCount(0);
  });
}
