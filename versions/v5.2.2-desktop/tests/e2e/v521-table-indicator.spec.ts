import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { applyCall, newGame, playCard } from '../../src/core/game';
import { PASS, SEATS, type GameState, type Seat } from '../../src/core/types';
import { createJoinNonce, LAN_SUPPORTED_AGREEMENTS, type RoomAction, type RoomRequest, type RoomResponse } from '../../src/online/protocol';
import { emptySession, encodeSession, STORAGE_KEY } from '../../src/persistence/session';

const seatNames: Record<Seat, string> = { N: '北', E: '东', S: '南', W: '西' };
const upright: Record<Seat, Seat> = { N: 'N', E: 'E', S: 'S', W: 'W' };
const eastPerspective: Record<Seat, Seat> = { N: 'E', E: 'S', S: 'W', W: 'N' };

async function addMobileCss(page: Page) {
  const mobileCss = readFileSync(process.env.BRIDGELAB_LAYOUT_TEST_CSS ?? new URL('../../../v5.2.1-mobile/mobile-overrides/mobile.css', import.meta.url), 'utf8');
  await page.addInitScript(css => {
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.append(style);
    });
  }, mobileCss);
}

async function openSolo(page: Page, game: GameState) {
  const history = Array.from({ length: game.board - 1 }, (_, index) => {
    let prior = newGame(index + 1, `v521-history-${index + 1}`);
    for (let i = 0; i < 4; i++) prior = applyCall(prior, prior.turn, PASS);
    return prior;
  });
  const raw = encodeSession({ ...emptySession(), game, history, delay: 1100 });
  await page.addInitScript(({ key, raw }) => localStorage.setItem(key, raw), { key: STORAGE_KEY, raw });
  await page.goto('/#/table');
  return page.getByTestId('bridge-table');
}

function southAuction(board: number): GameState {
  let game = newGame(board, `v521-auction-${board}`);
  while (game.turn !== 'S') game = applyCall(game, game.turn, PASS);
  return game;
}

function southPlay(board: number): GameState {
  let game = newGame(board, `v521-play-${board}`);
  while (game.turn !== 'E') game = applyCall(game, game.turn, PASS);
  game = applyCall(game, 'E', { kind: 'bid', level: 1, strain: 'NT' });
  for (let i = 0; i < 3; i++) game = applyCall(game, game.turn, PASS);
  return game;
}

async function checkFelt(table: Locator, board: number, dealer: Seat, vulnerable: readonly Seat[], turn: Seat, positions = upright) {
  const felt = table.getByTestId('table-felt');
  const marker = felt.getByTestId('table-board');
  const number = marker.getByTestId('table-board-number');
  const dealerMark = marker.getByTestId('table-dealer');
  await expect(marker).toBeVisible();
  const vulnerability = vulnerable.length === 0 ? '双方无局' : vulnerable.length === 4 ? '双方有局' : vulnerable.includes('N') ? '南北有局' : '东西有局';
  await expect(marker).toHaveAccessibleName(`第 ${board} 副 · ${vulnerability} · ${seatNames[dealer]}家发牌`);
  await expect(number).toHaveText(String(board));
  expect(await felt.innerText()).not.toMatch(/\p{Script=Han}/u);
  await expect(marker.locator('[data-board-edge]')).toHaveCount(4);
  await expect(marker.locator('[data-dealer="true"]')).toHaveCount(1);
  await expect(dealerMark).toHaveCount(1);
  await expect(marker.locator(`[data-board-edge="${dealer}"][data-dealer="true"]`).getByTestId('table-dealer')).toHaveText('D');
  await expect(dealerMark).toBeInViewport();
  await expect(table.locator('[data-turn="true"]')).toHaveCount(1);
  const markerBounds = (await marker.boundingBox())!;
  const numberBounds = (await number.boundingBox())!;
  expect(markerBounds.width).toBeLessThanOrEqual(65);
  expect(Math.abs(markerBounds.width - markerBounds.height), 'board marker is square').toBeLessThanOrEqual(1);
  expect(Math.abs(numberBounds.x + numberBounds.width / 2 - markerBounds.x - markerBounds.width / 2)).toBeLessThan(2);
  expect(Math.abs(numberBounds.y + numberBounds.height / 2 - markerBounds.y - markerBounds.height / 2)).toBeLessThan(2);
  const dealerBounds = (await dealerMark.boundingBox())!;
  const dealerDx = dealerBounds.x + dealerBounds.width / 2 - markerBounds.x - markerBounds.width / 2;
  const dealerDy = dealerBounds.y + dealerBounds.height / 2 - markerBounds.y - markerBounds.height / 2;
  const facing = positions[dealer];
  const dealerDistanceToSide = { N: -dealerDy, E: dealerDx, S: dealerDy, W: -dealerDx }[facing];
  expect(dealerDistanceToSide).toBeGreaterThan(facing === 'N' || facing === 'S' ? Math.abs(dealerDx) : Math.abs(dealerDy));
  const gapToNumber = {
    N: numberBounds.y - (dealerBounds.y + dealerBounds.height),
    E: dealerBounds.x - (numberBounds.x + numberBounds.width),
    S: dealerBounds.y - (numberBounds.y + numberBounds.height),
    W: numberBounds.x - (dealerBounds.x + dealerBounds.width),
  }[facing];
  expect(gapToNumber, `D at the ${facing} edge crowds board number ${board}`).toBeGreaterThan(0);

  for (const seat of SEATS) {
    const edge = marker.locator(`[data-board-edge="${seat}"]`);
    const station = table.getByTestId(`table-seat-${seat}`);
    const label = station.locator('[data-seat-label]');
    const position = positions[seat];
    await expect(edge).toHaveAttribute('data-vulnerable', String(vulnerable.includes(seat)));
    await expect(edge).toHaveAttribute('data-position', position);
    await expect(station).toHaveAttribute('data-position', position);
    await expect(label).toHaveText(seat);
    await expect(label).toBeVisible();
    const recentCall = station.getByLabel('最近叫品', { exact: true });
    for (const visibleLabel of await label.or(recentCall).all()) {
      const { x, y, width, height } = (await visibleLabel.boundingBox())!;
      const overlapsMarker = x < markerBounds.x + markerBounds.width && x + width > markerBounds.x
        && y < markerBounds.y + markerBounds.height && y + height > markerBounds.y;
      expect(overlapsMarker, `${seat} seat label overlaps board ${board}`).toBe(false);
    }
    expect(await station.innerText()).not.toMatch(/\p{Script=Han}/u);
    if (seat === turn) {
      await expect(station).toHaveAttribute('data-turn', 'true');
      await expect(station.getByLabel('当前轮次', { exact: true })).toHaveText('●');
      await expect(station.getByLabel('当前轮次', { exact: true })).toBeVisible();
    }

    const edgeBounds = (await edge.boundingBox())!;
    const dx = edgeBounds.x + edgeBounds.width / 2 - markerBounds.x - markerBounds.width / 2;
    const dy = edgeBounds.y + edgeBounds.height / 2 - markerBounds.y - markerBounds.height / 2;
    const distanceToSide = { N: -dy, E: dx, S: dy, W: -dx }[position];
    const distanceAcross = position === 'N' || position === 'S' ? Math.abs(dx) : Math.abs(dy);
    expect(distanceToSide).toBeGreaterThan(distanceAcross);

    const rgb = await edge.evaluate(element => getComputedStyle(element).backgroundColor);
    const [red, green, blue] = rgb.match(/[\d.]+/g)!.map(Number);
    expect(red > green + 20 && red > blue + 20, `${seat} edge color ${rgb}`).toBe(vulnerable.includes(seat));
  }
  return marker;
}

async function checkAuctionStatus(page: Page, table: Locator) {
  const currentTurn = page.getByText('轮到你叫牌', { exact: true }).filter({ visible: true });
  await expect(currentTurn).toHaveCount(1);
  await expect(currentTurn).toBeInViewport();
  await expect(table.getByText('轮到你', { exact: true }).filter({ visible: true })).toHaveCount(0);
  const systems = table.getByRole('button', { name: '体系卡', exact: true });
  await expect(systems).toBeVisible();
  return systems;
}

async function checkTrickScore(table: Locator, declarer: Seat, strain: 'NT' | 'C', tricks: { NS: number; EW: number }) {
  const score = table.getByTestId('trick-score');
  const contract = score.getByTestId('score-contract');
  const track = score.getByTestId('score-horizontal-bar');
  const target = track.getByTestId('score-target');
  await expect(contract).toHaveText(`1${strain === 'NT' ? 'NT' : ''}${declarer}`);
  await expect(contract.getByRole('img', { name: `${seatNames[declarer]}家庄`, exact: true })).toHaveText(declarer);
  if (strain === 'C') await expect(contract.locator('[data-suit="C"]')).toBeVisible();
  await expect(score.getByTestId('score-target-caption')).toHaveCount(0);
  await expect(score.getByTestId('score-announcement')).toHaveCSS('clip-path', 'inset(50%)');
  const declarerSide = declarer === 'N' || declarer === 'S' ? 'NS' : 'EW';
  for (const side of ['NS', 'EW'] as const) {
    const meter = score.getByRole('meter', { name: side === 'NS' ? /^南北/ : /^东西/ });
    await expect(meter).toHaveAttribute('aria-valuenow', String(tricks[side]));
    await expect(meter.locator('strong')).toHaveText(String(tricks[side]));
    await expect(track.locator(`[data-side="${side}"]`)).toHaveCount(tricks[side]);
  }
  await expect(target).toBeVisible();
  await expect(target).toHaveAttribute('data-target', '7');
  const trackBounds = (await track.boundingBox())!;
  const targetBounds = (await target.boundingBox())!;
  const contractBounds = (await contract.boundingBox())!;
  const relativePosition = (targetBounds.x + targetBounds.width / 2 - trackBounds.x) / trackBounds.width;
  expect(relativePosition).toBeCloseTo((declarerSide === 'NS' ? 7 : 6) / 13, 2);
  expect(targetBounds.y).toBeGreaterThanOrEqual(contractBounds.y + contractBounds.height);
}

async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await info.attach(name, { contentType: 'image/png', path });
}

async function checkPortrait(page: Page, marker: Locator, width: number) {
  await expect(marker).toBeInViewport({ ratio: .99 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  await expect(page.getByRole('navigation', { name: '主导航', exact: true })).toBeInViewport({ ratio: 1 });
}

for (const [board, dealer, vulnerable] of [
  [1, 'N', []], [2, 'E', ['N', 'S']], [3, 'S', ['E', 'W']], [4, 'W', ['N', 'E', 'S', 'W']],
] as const) {
  test(`desktop board ${board} paints the correct vulnerability edges`, async ({ page }, info) => {
    const table = await openSolo(page, southAuction(board));
    await checkFelt(table, board, dealer, vulnerable, 'S');
    await checkAuctionStatus(page, table);
    await capture(page, info, `desktop-board-${board}`);
  });
}

test.describe('portrait touch input', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('a two-digit board at 320×568 leaves room for the side dealer badge', async ({ page }, info) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await addMobileCss(page);
    const table = await openSolo(page, southAuction(18));
    const marker = await checkFelt(table, 18, 'E', ['N', 'S'], 'S');
    await checkPortrait(page, marker, 320);
    await capture(page, info, 'board-18-320x568');
  });

  test('solo auction at 320×568 keeps the board visible and accepts a call', async ({ page }, info) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await addMobileCss(page);
    let game = southAuction(3);
    game = applyCall(game, 'S', { kind: 'bid', level: 1, strain: 'NT' });
    game = applyCall(game, 'W', PASS);
    game = applyCall(game, 'N', PASS);
    game = applyCall(game, 'E', { kind: 'bid', level: 2, strain: 'C' });
    const table = await openSolo(page, game);
    const marker = await checkFelt(table, 3, 'S', ['E', 'W'], 'S');
    await checkPortrait(page, marker, 320);
    const systems = await checkAuctionStatus(page, table);
    await capture(page, info, 'solo-auction-320x568');
    await systems.tap();
    const dialog = page.getByRole('dialog', { name: '叫牌体系卡' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '关闭', exact: true }).tap();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: '不叫 Pass' }).tap();
    await expect(page.getByTestId('app')).toHaveAttribute('data-actions', String(game.actions.length + 1));
    await expect(table.getByTestId('table-seat-W')).toHaveAttribute('data-turn', 'true');
  });

  test('solo play at 390×844 keeps the board visible and accepts a card', async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await addMobileCss(page);
    const game = southPlay(4);
    const table = await openSolo(page, game);
    const marker = await checkFelt(table, 4, 'W', SEATS, 'S');
    await checkPortrait(page, marker, 390);
    await checkTrickScore(table, 'E', 'NT', game.tricksWon);
    await capture(page, info, 'solo-play-390x844');
    const card = table.getByTestId('table-hand-S').locator('button:enabled').first();
    const cardId = (await card.getAttribute('data-card'))!;
    expect(playCard(game, 'S', cardId).turn).toBe('W');
    await card.tap();
    await expect(page.getByTestId('app')).toHaveAttribute('data-actions', String(game.actions.length + 1));
    await expect(table.getByTestId('current-trick').locator('[data-seat="S"]')).toBeVisible();
    await expect(table.getByTestId('table-seat-W')).toHaveAttribute('data-turn', 'true');
  });

  test('LAN East sees the rotated board during live auction and dummy play', async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await addMobileCss(page);
    const { createServer } = await import('vite');
    const vite = await createServer({
      root: fileURLToPath(new URL('../../', import.meta.url)),
      configFile: false,
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { middlewareMode: true, ws: false, watch: null },
    });
    try {
      // Load the room's TS graph (including JSON) through Vite, just as the browser bundle does.
      const { LanRoom } = await vite.ssrLoadModule('/src/online/room.ts') as typeof import('../../src/online/room');
      const room = new LanRoom({ now: () => 0 });
      const tokens = new Map<Seat, string>();
      const actions: RoomAction[] = [];
      let id = 0;
      const request = (payload: RoomRequest): Extract<RoomResponse, { ok: true }> => {
        const reply = room.request({ ...payload, supportedAgreements: LAN_SUPPORTED_AGREEMENTS });
        if (!reply.ok) throw new Error(`${reply.code}: ${reply.message}`);
        return reply;
      };
      const snapshot = (seat: Seat) => request({ kind: 'poll', token: tokens.get(seat)! }).snapshot;
      const act = (seat: Seat, action: RoomAction) => request({ kind: 'action', token: tokens.get(seat)!, id: `fixture-${++id}`, revision: snapshot(seat).revision, action }).snapshot;
      for (const seat of ['N', 'S', 'W'] as const) {
        const initial = request({ kind: 'join', seat, roomCode: room.roomCode, nonce: createJoinNonce() });
        tokens.set(seat, initial.token!);
        act(seat, { kind: 'ready', ready: true });
      }
      await page.route('**/api/lan/capabilities', route => route.fulfill({ json: { canHost: false } }));
      await page.route('**/api/lan/connect', async route => {
        const { payload } = route.request().postDataJSON() as { payload: RoomRequest };
        const reply = request(payload);
        if (payload.kind === 'join') tokens.set(payload.seat, reply.token!);
        if (payload.kind === 'action') actions.push(payload.action);
        await route.fulfill({ json: reply });
      });

      await page.goto('/#/online');
      await page.getByLabel('东家', { exact: true }).check();
      await page.getByLabel('房主地址').fill('192.168.1.8:51894');
      await page.getByLabel('房间码').fill(room.roomCode);
      await page.getByRole('button', { name: '加入房间' }).tap();
      await page.getByRole('button', { name: '准备', exact: true }).tap();
      const table = page.getByTestId('lan-bridge-table');
      await expect(table).toHaveAttribute('data-phase', 'auction');

      for (const seat of SEATS) act(seat, { kind: 'call', call: PASS });
      expect(act('N', { kind: 'nextBoard' })).toMatchObject({ board: 2, vulnerability: 'NS', turn: 'E' });
      await expect(table.getByTestId('table-board-number')).toHaveText('2');
      const marker = await checkFelt(table, 2, 'E', ['N', 'S'], 'E', eastPerspective);
      await checkPortrait(page, marker, 390);
      await capture(page, info, 'lan-east-auction-390x844');
      await table.getByRole('button', { name: '叫 1C' }).tap();
      await expect.poll(() => actions.at(-1)).toMatchObject({ kind: 'call', call: { kind: 'bid', level: 1, strain: 'C' } });
      await expect(table.getByTestId('table-seat-S')).toHaveAttribute('data-turn', 'true');

      for (const seat of ['S', 'W', 'N'] as const) act(seat, { kind: 'call', call: PASS });
      const openingLead = snapshot('S').legalCardIds[0];
      act('S', { kind: 'play', cardId: openingLead });
      await expect(table).toHaveAttribute('data-phase', 'play');
      await checkFelt(table, 2, 'E', ['N', 'S'], 'W', eastPerspective);
      await checkTrickScore(table, 'E', 'C', { NS: 0, EW: 0 });
      await capture(page, info, 'lan-east-play-390x844');
      // A suit is fanned in DOM order. The last legal card has an exposed center.
      const dummyCard = table.getByTestId('table-hand-W').locator('button:enabled').last();
      const cardId = await dummyCard.getAttribute('data-card');
      await dummyCard.tap();
      await expect.poll(() => actions.at(-1)).toEqual({ kind: 'play', cardId });
      expect(snapshot('E')).toMatchObject({ turn: 'N', currentTrick: [expect.objectContaining({ seat: 'S' }), expect.objectContaining({ seat: 'W' })] });
      await expect(table.getByTestId('table-seat-N')).toHaveAttribute('data-turn', 'true');
    } finally {
      await vite.close();
    }
  });
});
