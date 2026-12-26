// shared/eft-assets.js：學生素材由後端 /api/assets/me 用各玩家的登入帳號查，回傳完整網址。
// 素材 API 或圖片卡住時，逾時改用內建箭頭，遊戲照樣開始。
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, gamePlayers, loginAs, recordWrites, sessionsOf, pressStart } from '../support/helpers.mjs';
import { SITE_ROOT } from '../support/site.mjs';
import { ASSET_ORIGIN as ASSET_HOST } from '../support/csp.mjs';

// ASSET_HOST 是素材服務：後端回的是這個網址底下的完整網址，圖片由瀏覽器直接載入（CSP 的 img-src 准這個來源）。
const ARROW_IMAGE = fs.readFileSync(`${SITE_ROOT}/EFT/assets/arrow/箭頭01.webp`);

// 不呼叫 fulfill / continue，請求就一直懸著。
const hang = () => {};

/** 依登入 token 的前綴（student-token、student2-token）回傳各玩家的 EFT 素材，並記下每次帶的 token。 */
async function routeAssets(page, filesByToken) {
  const tokens = [];
  await page.route('**/api/assets/me', (route) => {
    const token = (route.request().headers().authorization || '').replace(/^Bearer\s+/i, '');
    tokens.push(token.split('.')[0]);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ EFT: { assets: { files: filesByToken[token.split('.')[0]] || [] } } }),
    });
  });
  return tokens;
}

for (const game of [
  { name: 'EFT_single', session: STUDENT, path: 'EFT/single.html', field: '[data-ui="bubble-field"] .bubble' },
  { name: 'EFT_double', session: DOUBLE, path: 'EFT/double.html', field: '.player-1 [data-ui="bubble-field"] .bubble' },
]) {
  test(`#15 ${game.name} 素材 API 不回應，逾時後用內建箭頭開始`, async ({ page }) => {
    await page.route('**/api/assets/me', hang);
    await loginAs(page, game.session);
    await page.goto(game.path);
    await pressStart(page);
    await expect(page.locator(game.field)).toHaveCount(3, { timeout: 9000 });
  });
}

test('#15 上傳的箭頭圖卡住時，逾時改用本機箭頭', async ({ page }) => {
  await routeAssets(page, { 'student-token': [`${ASSET_HOST}/hang-1.png`, `${ASSET_HOST}/hang-2.png`] });
  await page.route(`${ASSET_HOST}/hang-*.png`, hang);
  await loginAs(page, STUDENT);
  // 懸著的圖片會讓 load 事件一直不觸發（遊戲本身不受影響），所以只等 DOM 就緒。
  await page.goto('EFT/single.html', { waitUntil: 'domcontentloaded' });
  await pressStart(page);
  await expect(page.locator('[data-ui="bubble-field"] .bubble')).toHaveCount(3, { timeout: 9000 });
  const loaded = await page.evaluate(async () => {
    const { loadArrows } = await import('/shared/eft-assets.js');
    return loadArrows(1);
  });
  // 素材清單查成功（fallback null），卡住的兩張上傳圖換成內建箭頭並記成載不到（#154）。
  expect(loaded).toEqual({
    arrows: ['assets/arrow/箭頭00.webp', 'assets/arrow/箭頭01.webp', 'assets/arrow/箭頭02.webp'],
    fallback: null,
    failed: [`${ASSET_HOST}/hang-1.png`, `${ASSET_HOST}/hang-2.png`],
  });
});

test('#116 單人用自己的登入要素材，上傳的箭頭載入素材服務上的圖', async ({ page }) => {
  const upload = `${ASSET_HOST}/uploads/S099/EFT/arrow.png`;
  const tokens = await routeAssets(page, { 'student-token': [upload] });
  await page.route(`${ASSET_HOST}/uploads/**`, (route) => route.fulfill({ status: 200, contentType: 'image/webp', body: ARROW_IMAGE }));
  await loginAs(page, STUDENT);
  await page.goto('EFT/single.html');
  await pressStart(page);
  await expect(page.locator('[data-ui="bubble-field"] .bubble')).toHaveCount(3, { timeout: 9000 });

  const loaded = await page.evaluate(async () => {
    const { loadArrows } = await import('/shared/eft-assets.js');
    return (await loadArrows(1)).arrows;
  });

  expect(loaded).toEqual(['assets/arrow/箭頭00.webp', upload]);
  expect([...new Set(tokens)]).toEqual(['student-token']);
});

test('#116 雙人各用自己的登入要素材，拿到各自的箭頭', async ({ page }) => {
  const p1 = `${ASSET_HOST}/uploads/S099/EFT/p1.png`;
  const p2 = `${ASSET_HOST}/uploads/S088/EFT/p2.png`;
  const tokens = await routeAssets(page, { 'student-token': [p1], 'student2-token': [p2] });
  await page.route(`${ASSET_HOST}/uploads/**`, (route) => route.fulfill({ status: 200, contentType: 'image/webp', body: ARROW_IMAGE }));
  await loginAs(page, DOUBLE);
  await page.goto('EFT/double.html');
  await pressStart(page);
  await expect(page.locator('.player-1 [data-ui="bubble-field"] .bubble')).toHaveCount(3, { timeout: 9000 });

  const loaded = await page.evaluate(async () => {
    const { loadArrows } = await import('/shared/eft-assets.js');
    return (await Promise.all([1, 2].map(loadArrows))).map(({ arrows }) => arrows);
  });

  expect(loaded).toEqual([['assets/arrow/箭頭00.webp', p1], ['assets/arrow/箭頭00.webp', p2]]);
  expect([...new Set(tokens)].sort()).toEqual(['student-token', 'student2-token']);
});

// 素材紀錄（#154）：成績的 data.assets 記下這一局看到的箭頭與改用內建的原因。
// 記憶階段的三顆泡泡沒有箭頭；作答階段的泡泡（aria-label 有「箭頭」）畫上去才算看過。
const arrowBubbles = (page, field) => page.locator(`${field} [aria-label*="箭頭"]`);

test('#154 單人成績帶看到的箭頭，載不到的上傳圖記在 failed', async ({ page }) => {
  const ok = `${ASSET_HOST}/uploads/S099/EFT/ok.png`;
  const missing = `${ASSET_HOST}/uploads/S099/EFT/%E7%BC%BA.png`;
  const writes = await recordWrites(page);
  await routeAssets(page, { 'student-token': [ok, missing] });
  await page.route(`${ASSET_HOST}/uploads/**`, (route) => (route.request().url() === ok
    ? route.fulfill({ status: 200, contentType: 'image/webp', body: ARROW_IMAGE })
    : route.fulfill({ status: 404, body: '' })));
  await loginAs(page, STUDENT);
  await page.goto('EFT/single.html');
  await pressStart(page);
  await expect(arrowBubbles(page, '[data-ui="bubble-field"]')).toHaveCount(3, { timeout: 9000 });

  await (await gamePlayers(page)).evaluate((players) => { void players[0].save(3); });
  await expect.poll(() => sessionsOf(writes).length).toBe(1);

  expect(sessionsOf(writes)[0].body.data.assets).toEqual({
    shown: ['builtin:箭頭00.webp'], fallback: 'image-failed', failed: ['缺.png'],
  });
});

test('#154 單人素材 API 不回應，成績記 asset-timeout', async ({ page }) => {
  const writes = await recordWrites(page);
  await page.route('**/api/assets/me', hang);
  await loginAs(page, STUDENT);
  await page.goto('EFT/single.html');
  await pressStart(page);
  await expect(arrowBubbles(page, '[data-ui="bubble-field"]')).toHaveCount(3, { timeout: 9000 });

  await (await gamePlayers(page)).evaluate((players) => { void players[0].save(3); });
  await expect.poll(() => sessionsOf(writes).length).toBe(1);

  expect(sessionsOf(writes)[0].body.data.assets).toEqual({ shown: ['builtin:箭頭00.webp'], fallback: 'asset-timeout' });
});

test('#154 雙人兩位玩家的成績各記各的', async ({ page }) => {
  const p1 = `${ASSET_HOST}/uploads/S099/EFT/p1.png`;
  const writes = await recordWrites(page);
  await routeAssets(page, { 'student-token': [p1], 'student2-token': [] });
  await page.route(`${ASSET_HOST}/uploads/**`, (route) => route.fulfill({ status: 404, body: '' }));
  await loginAs(page, DOUBLE);
  await page.goto('EFT/double.html');
  await pressStart(page);
  for (const field of ['.player-1 [data-ui="bubble-field"]', '.player-2 [data-ui="bubble-field"]']) {
    await expect(arrowBubbles(page, field)).toHaveCount(3, { timeout: 9000 });
  }

  await page.evaluate(async () => {
    const { players } = await import(document.querySelector('script[type="module"][src*="double.js"]').src);
    await Promise.all(players.map((player) => player.save(3)));
  });
  await expect.poll(() => sessionsOf(writes).length).toBe(2);

  const byPlayer = Object.fromEntries(sessionsOf(writes).map((request) => [
    (request.headers.authorization || '').replace(/^Bearer\s+/i, '').split('.')[0], request.body.data.assets,
  ]));
  expect(byPlayer['student-token']).toEqual({ shown: ['builtin:箭頭00.webp'], fallback: 'image-failed', failed: ['p1.png'] });
  expect(byPlayer['student2-token']).toEqual({ shown: ['builtin:箭頭00.webp'], fallback: null });
});
