import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { type MatchBoard } from '../../src/match/engine';
import { STORAGE_KEY } from '../../src/persistence/session';

async function currentBoard(page: Page): Promise<MatchBoard | null> {
  return page.evaluate(key => {
    const raw = localStorage.getItem(key);
    const match = raw && JSON.parse(raw).activeMatch;
    return match ? match.boards[match.currentBoard - 1] : null;
  }, STORAGE_KEY);
}

async function openImpSetup(page: Page) {
  await page.goto('/#/setup');
  await page.getByRole('button', { name: /双桌 IMP/ }).click();
  await page.getByRole('button', { name: '8 副' }).click();
  await page.getByText('高级设置', { exact: true }).click();
  await page.getByRole('button', { name: '复现发牌' }).click();
  await page.getByLabel('发牌编号').fill('parallel-reference-browser');
  await page.getByRole('button', { name: '完成', exact: true }).click();
  return page.getByRole('switch', { name: '参考桌 AI 机器人', exact: true });
}

async function startMatchAndWaitForSouth(page: Page) {
  await page.getByRole('button', { name: /开始比赛/ }).click();
  await expect(page).toHaveURL(/#\/table$/);
  await expect(page.getByTestId('app')).toHaveAttribute('data-controller', 'S', { timeout: 30_000 });
  await expect(page.getByTestId('app')).toHaveAttribute('data-phase', 'auction');
}

async function expectComparisonHidden(page: Page) {
  await expect(page.getByRole('region', { name: '双桌比较', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '参考桌复盘' })).toHaveCount(0);
}

test('the local reference starts through match setup while the main table awaits South', async ({ page }) => {
  let cloudDecisions = 0;
  await page.route('**/api/model/**', route => {
    if (route.request().url().endsWith('/decide')) cloudDecisions++;
    return route.fulfill({ status: 503, json: { ok: false, code: 'unavailable' } });
  });

  const referenceSwitch = await openImpSetup(page);
  await expect(referenceSwitch).not.toBeChecked();
  await expect(referenceSwitch).toBeDisabled();
  await expect(page.getByRole('combobox', { name: '参考桌 AI 模型', exact: true })).toBeDisabled();
  await startMatchAndWaitForSouth(page);
  await expect.poll(async () => (await currentBoard(page))?.reference?.actions.length ?? 0).toBeGreaterThan(0);

  const before = (await currentBoard(page))!;
  expect(before.main.actions.map(action => action.seat)).toEqual(['N', 'E']);
  expect(before.reference?.seed).toBe(before.main.seed);
  expect(before.scoreNS).toBeNull();
  expect(before.imps).toBeNull();
  expect(cloudDecisions).toBe(0);
  await expectComparisonHidden(page);

  await page.reload();
  await expect(page.getByTestId('app')).toHaveAttribute('data-controller', 'S');
  await expect.poll(async () => {
    const current = await currentBoard(page);
    return current?.reference?.actions.slice(0, before.reference!.actions.length);
  }).toEqual(before.reference!.actions);
  expect((await currentBoard(page))?.main).toEqual(before.main);
  await expectComparisonHidden(page);
});

test('a successful connection test makes its model selectable for the separate reference request', async ({ page }, info) => {
  const mobileCss = readFileSync(new URL('../../../v5.2.1-mobile/mobile-overrides/mobile.css', import.meta.url), 'utf8');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(css => {
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.append(style);
    });
  }, mobileCss);
  const testedModel = 'reference-tested';
  const discoveryOnly = 'discovered-only';
  const modelRequests: string[] = [];
  let model = discoveryOnly;
  let testedModels: string[] = [];
  const config = () => ({ baseUrl: 'https://api.openai.com/v1', model, hasKey: true, remember: false,
    reasoningApplies: false, reasoningEffort: 'high', testedModels });

  await page.route('**/api/model/**', async route => {
    const path = new URL(route.request().url()).pathname.split('/').at(-1);
    switch (path) {
      case 'status': return route.fulfill({ json: { ok: true, session: 'robot-browser-fixture', config: config() } });
      case 'models': return route.fulfill({ json: { ok: true, models: [discoveryOnly, testedModel] } });
      case 'config':
        model = route.request().postDataJSON().model;
        return route.fulfill({ json: { ok: true, config: config() } });
      case 'test':
        if (model !== testedModel) return route.fulfill({ status: 401, json: { ok: false, code: 'auth' } });
        testedModels = [testedModel];
        return route.fulfill({ json: { ok: true, config: config() } });
      case 'decide':
        modelRequests.push(route.request().postDataJSON().model);
        return route.fulfill({ json: { ok: true, content: JSON.stringify({ action: 'pass', publicMeaning: 'pass', reason: '本手没有合适开叫。' }) } });
      default: return route.abort();
    }
  });

  await page.goto('/#/settings');
  await page.getByRole('button', { name: 'AI 模型设置', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'AI 模型设置' });
  await settings.getByRole('button', { name: '获取模型列表' }).click();
  await expect(settings.getByRole('combobox', { name: '可用模型' }).getByRole('option', { name: discoveryOnly })).toBeAttached();
  await settings.getByRole('button', { name: '测试连接' }).click();
  await expect(settings.getByRole('status')).toContainText('认证失败');
  await settings.getByRole('combobox', { name: '可用模型' }).selectOption(testedModel);
  await settings.getByRole('button', { name: '保存', exact: true }).click();
  await settings.getByRole('button', { name: '测试连接' }).click();
  await expect(settings.getByRole('status')).toContainText('连接成功');

  const referenceSwitch = await openImpSetup(page);
  await expect(page.getByRole('switch', { name: '主桌 AI 机器人', exact: true })).toHaveCount(0);
  await expect(referenceSwitch).not.toBeChecked();
  await referenceSwitch.click();
  await expect(referenceSwitch).toBeChecked();
  const models = page.getByRole('combobox', { name: '参考桌 AI 模型', exact: true });
  await expect(models.getByRole('option', { name: testedModel, exact: true })).toBeAttached();
  await expect(models.getByRole('option', { name: discoveryOnly, exact: true })).toHaveCount(0);
  await models.selectOption(testedModel);
  await expect(models).toBeInViewport();
  expect((await models.boundingBox())!.width).toBeGreaterThan(120);
  await page.screenshot({ path: info.outputPath('android-reference-model.png') });
  await startMatchAndWaitForSouth(page);

  await expect.poll(async () => (await currentBoard(page))?.referenceScoreNS).toBe(0);
  const before = (await currentBoard(page))!;
  expect(before.reference?.actions.map(action => action.seat)).toEqual(['N', 'E', 'S', 'W']);
  expect(before.reference?.actions.map(action => action.robotDecision)).toEqual(['N', 'E', 'S', 'W'].map(controller => ({
    source: 'cloud', table: 'reference', controller,
  })));
  expect(before.reference?.actions[0]).toMatchObject({ kind: 'call', publicCallMeaning: expect.stringContaining('不叫') });
  expect(JSON.stringify(before.reference)).not.toContain('本手没有合适开叫。');
  expect(before.main.actions.map(action => action.robotDecision?.source)).toEqual(['local', 'local']);
  expect(modelRequests).toEqual(Array(4).fill(testedModel));
  expect(before.scoreNS).toBeNull();
  expect(before.imps).toBeNull();
  await expectComparisonHidden(page);

  await page.reload();
  await expect(page.getByTestId('app')).toHaveAttribute('data-controller', 'S');
  expect(await currentBoard(page)).toEqual(before);
  expect(modelRequests).toHaveLength(4);
  await expectComparisonHidden(page);
});

test('AI bids show only the approved call meaning on the live table and in review', async ({ page }, info) => {
  const model = 'public-bidding-fixture';
  const privateReason = '私有思路标记：我手里是这组牌。';
  const injectedMeaning = '私有手牌标记：我持有黑桃 A。';
  let decisions = 0;
  await page.route('**/api/model/**', route => {
    if (route.request().url().endsWith('/status')) {
      return route.fulfill({ json: { ok: true, session: 'public-meaning-fixture', config: {
        baseUrl: 'https://api.openai.com/v1', model, hasKey: true, remember: false, reasoningApplies: false,
        reasoningEffort: 'high', testedModels: [model],
      } } });
    }
    if (route.request().url().endsWith('/decide')) {
      decisions++;
      return route.fulfill({ json: { ok: true, content: JSON.stringify({
        action: 'pass', reason: privateReason, publicMeaning: decisions === 2 ? injectedMeaning : 'pass',
      }) } });
    }
    return route.abort();
  });
  await page.goto('/#/setup');
  const mainSwitch = page.getByRole('switch', { name: '主桌 AI 机器人' });
  await expect(mainSwitch).toBeChecked();
  await startMatchAndWaitForSouth(page);
  const before = (await currentBoard(page))!;
  expect(before.main.actions[0]).toMatchObject({ kind: 'call', publicCallMeaning: expect.stringContaining('不叫') });
  expect(before.main.actions[1]).not.toHaveProperty('publicCallMeaning');
  expect(JSON.stringify(before.main)).not.toContain(privateReason);
  expect(JSON.stringify(before.main)).not.toContain(injectedMeaning);

  const history = page.getByTestId('table-auction-history');
  await history.getByLabel('北 Pass', { exact: true }).locator('..').focus();
  await expect(page.getByRole('tooltip')).toContainText('不叫');
  await expect(page.getByRole('tooltip')).not.toContainText(privateReason);
  await page.screenshot({ path: info.outputPath('public-bid-meaning-tooltip.png') });
  await page.getByRole('button', { name: '不叫 Pass', exact: true }).click();
  await expect(page.getByTestId('app')).toHaveAttribute('data-phase', 'passedOut');
  const result = page.getByRole('dialog', { name: '本副结果' });
  await result.getByRole('button', { name: '双明手分析' }).click();
  await page.getByRole('tab', { name: '叫牌', exact: true }).click();
  await page.getByTestId('analysis-call-1').click();
  await expect(page.getByTestId('analysis-call-explanation')).toContainText('不叫');
  await expect(page.getByTestId('analysis-decision-source')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(privateReason);
  await expect(page.locator('body')).not.toContainText(injectedMeaning);
});
