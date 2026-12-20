// 網路慢時，假時鐘要等請求回來才推進。
// 頁面上等網路的逾時（素材清單、後半局報表、圖片、成績都是 5 秒）用的是測試的假時鐘。以前 waitFor 不管請求回來了沒
// 就照推，CI 慢一點時頁面先走逾時那條路，或 waitFor 的 240 步在約 1 秒內用完，出現「等待逾時：遊戲載入完成」。
// 這裡讓每個請求都晚 DELAY_MS 毫秒（真實時間）才處理，結果要和網路快時一樣。
/* global saveGameDataToBackend -- DAT/single.js 的頂層函式，在 page.evaluate 裡呼叫 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStaticServer, launchBrowser, openGame, ASSET_HOST } from './helpers.js';

const DELAY_MS = 100;
const files = ['/uploads/initial.png', '/uploads/evolved.png'];
const delay = () => new Promise((resolve) => setTimeout(resolve, DELAY_MS));

// 每個請求先等 DELAY_MS 再照 openGame 的預設處理。firstHalf 指定時，報表回「這個課次在這個模式只完成前半」。
function slowNetwork({ firstHalf } = {}) {
  return async ({ route, url }) => {
    await delay();
    if (!firstHalf || !/\/api\/students\/[^/]+\/report$/.test(new URL(url).pathname)) return false;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ records: [{ gameType: 'DAT', mode: firstHalf, currentDay: 1, stats: { stage: 3 } }] }),
    });
    return true;
  };
}

describe(`網路慢時（每個請求晚 ${DELAY_MS} 毫秒）假時鐘等請求回來`, () => {
  let server;
  let browser;
  before(async () => { server = await startStaticServer(); browser = await launchBrowser(); });
  after(async () => { await browser?.close(); await server?.close(); });

  for (const game of ['single', 'double']) {
    const players = game === 'double' ? 2 : 1;

    test(`${game}：遊戲照常載入，用學生上傳的圖、照報表從第 4 關開始，可以作答`, async () => {
      const session = await openGame(browser, server.origin, { game, assetFiles: files, routeOverride: slowNetwork({ firstHalf: game }) });
      try {
        const images = (await session.driver.snapshot()).map((snap) => snap.image);
        assert.deepEqual(images, Array(players).fill(`${ASSET_HOST}${files[0]}`), '素材清單沒有逾時，用的是學生的圖');
        const rounds = await session.page.locator(game === 'single' ? '#round' : '[data-ui="round"]').allTextContents();
        assert.equal(rounds.length, players);
        for (const round of rounds) assert.match(round, /第 4 \/ 6 關/, '報表沒有逾時，從第 4 關開始');
        const results = await session.driver.playQuestion(...Array(players).fill('correct'));
        for (const result of results) assert.match(result.message, /＋1 分/);
        assert.deepEqual(session.pageErrors, []);
      } finally { await session.context.close(); }
    });
  }

  test('single：直接存一次檔，成績送到，記的是學生的圖', async () => {
    const session = await openGame(browser, server.origin, { game: 'single', assetFiles: files, routeOverride: slowNetwork() });
    try {
      await session.page.evaluate(() => {
        saveGameDataToBackend({
          stage: 1, score: 1, wrong: 0, accuracy: 1, duration: 1000, levelAccuracy: '1',
          avgReactionMs: 500, questionCount: 1, aimRatio: 1, focusMs: 1000,
        });
      });
      // 成績要先拿票再送（兩個請求）；送出的逾時也用假時鐘。tick 等請求回來才推進。
      for (let i = 0; i < 100 && !session.sessionPosts.length; i++) await session.driver.tick(100);
      assert.equal(session.sessionPosts.length, 1, '成績送到');
      assert.deepEqual(session.sessionPosts[0].data.assets, { shown: ['initial.png'], fallback: null });
    } finally { await session.context.close(); }
  });
});
