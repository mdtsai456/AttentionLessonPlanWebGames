// 勇闖迷宮的題庫（asset/主題資料.csv）讀不到時不開局：走共用的等待畫面，顯示「遊戲資料載入失敗」與「重新載入」（#278）。
// 以前會悄悄換成寫在程式裡的另一套題目，成績分不出用了哪一套。
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { test, TEST_CSV } from './helpers.mjs';

const wait = (t) => t.page.locator('.webgame-image-wait');
const notStarted = async (t) => {
  const { level, playing } = await t.snapshot();
  assert.deepEqual({ level, playing }, { level: 0, playing: false }, '不能開局');
  assert.equal(await t.page.locator('.item[src]').count(), 0, '不能出題');
};

for (const game of ['single', 'double']) {
  for (const [how, reply] of [['404', 404], ['斷線', 'abort']]) {
    test(`themes ${game} 題庫讀不到（${how}）：隔 1 秒再試兩次，還是不行就顯示「重新載入」，不開局`, async ({ gamePage }) => {
      const t = await gamePage(game, { csv: () => reply });try {
        await expect.poll(t.csvRequests).toBe(1);
        // 還在重試時不能先說失敗。
        await t.advance(900);
        await expect(wait(t)).not.toContainText('載入失敗');
        await t.advance(100);await expect.poll(t.csvRequests).toBe(2);
        await t.advance(1000);await expect.poll(t.csvRequests).toBe(3);
        await expect(wait(t)).toContainText('遊戲資料載入失敗，請確認網路連線後按「重新載入」。');
        await expect(wait(t).getByRole('button', { name: '重新載入' })).toBeFocused();
        await expect(wait(t).getByRole('button', { name: '返回選遊戲' })).toBeVisible();
        await t.advance(5000);
        assert.equal(t.csvRequests(), 3, '試完三次就不再要');
        await notStarted(t);
      } finally { await t.close(); }
    });
  }

  test(`themes ${game} 題庫第一次讀不到、第二次讀到（網路閃斷）：照常開局，題目來自題庫`, async ({ gamePage }) => {
    const t = await gamePage(game, { csv: (count) => (count === 1 ? 'abort' : TEST_CSV) });try {
      await t.ready();
      assert.equal(t.csvRequests(), 2);
      await expect(wait(t)).toHaveCount(0);
      const { players } = await t.snapshot();
      assert.ok(players.every(({ question }) => question.prompt === '請選擇符合「測試主題1」的方向'
        && [...question.items].sort().join() === ['蘋果', '鉛筆'].sort().join()), JSON.stringify(players.map((p) => p.question)));
    } finally { await t.close(); }
  });

  test(`themes ${game} 題庫第一次卡住（沒回應也沒斷線）：10 秒後放掉重試，照常開局`, async ({ gamePage }) => {
    const t = await gamePage(game, { csv: (count) => (count === 1 ? 'stall' : TEST_CSV) });try {
      // 逾時用瀏覽器自己的計時（AbortSignal.timeout），假時鐘快轉不了；放掉之後的隔 1 秒才是假時鐘。
      await expect.poll(async () => { await t.advance(1000); return t.csvRequests(); }, { timeout: 20_000 }).toBe(2);
      await t.ready();
      await expect(wait(t)).toHaveCount(0);
    } finally { await t.close(); }
  });

  test(`themes ${game} 題庫內容看不懂（沒有「主題」欄）：不重試，顯示「重新載入」，不開局`, async ({ gamePage }) => {
    const t = await gamePage(game, { csv: '這不是題庫\n1,2,3' });try {
      await expect(wait(t)).toContainText('遊戲資料載入失敗');
      await t.advance(3000);
      assert.equal(t.csvRequests(), 1);
      await notStarted(t);
    } finally { await t.close(); }
  });

  test(`themes ${game} 按「重新載入」重新整理頁面，這次讀到題庫就開局`, async ({ gamePage }) => {
    let broken = true;
    const t = await gamePage(game, { csv: () => (broken ? 404 : TEST_CSV) });try {
      // 每次請求失敗後才排下一次重試，所以一次一次快轉。
      for (const count of [1, 2, 3]) { await expect.poll(t.csvRequests).toBe(count);await t.advance(1000); }
      await expect(wait(t)).toContainText('遊戲資料載入失敗');
      broken = false;
      await wait(t).getByRole('button', { name: '重新載入' }).click();
      await t.page.getByRole('button', { name: '開始', exact: true }).click();
      await expect(t.page.locator('.item-left[src]:not(.is-fading)').first()).toBeVisible();
      await expect(wait(t)).toHaveCount(0);
    } finally { await t.close(); }
  });
}
