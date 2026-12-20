// #150：遊戲中途 Windows 把快了 10 分鐘的裝置時鐘往回調（page.clock.setSystemTime 只動 Date，
// 不動 performance.now，和真的校正時鐘一樣）。關卡截止與時長照實際經過的時間，不能卡住、變負數或灌大。
// 測試畫面見 eft-harness.mjs。
import { test, expect } from '@playwright/test';
import { openHarness } from './eft-harness.mjs';

test('漂浮泡泡：關卡進行到一半裝置時鐘往回調 10 分鐘，第 1 關仍在 60 秒結束，時長 60 秒，結束時間是現在的裝置時間', async ({ page }) => {
  await openHarness(page);
  await page.clock.runFor(30_000);
  await page.clock.setSystemTime(await page.evaluate(() => Date.now() - 600_000));
  await page.clock.runFor(29_000);
  expect(await page.evaluate(() => window.ended)).toHaveLength(0);
  await page.clock.runFor(2_000);
  expect(await page.evaluate(() => window.ended.map((item) => item.stage))).toEqual([1]);

  const { stats, now } = await page.evaluate(() => ({ stats: window.player.checkpointStats(1), now: Date.now() }));
  expect(stats.duration).toBeGreaterThanOrEqual(60_000);
  expect(stats.duration).toBeLessThan(61_000);
  // 結束時間用校正後的時鐘換算：第 1 關結束在 1 秒內之前。
  expect(now - stats.endTime).toBeGreaterThanOrEqual(0);
  expect(now - stats.endTime).toBeLessThan(1_500);
});

test('漂浮泡泡：裝置時鐘往前跳 10 分鐘，第 1 關不會提早結束', async ({ page }) => {
  await openHarness(page);
  await page.clock.runFor(10_000);
  await page.clock.setSystemTime(await page.evaluate(() => Date.now() + 600_000));
  // 第 1 題 11000 逾時、12100 出第 2 題：這時會檢查本關剩餘時間。
  await page.clock.runFor(3_000);
  expect(await page.evaluate(() => window.ended)).toHaveLength(0);
  expect(await page.evaluate(() => window.player.getState())).toMatchObject({ stage: 1, index: 1, phase: 'memory' });
});
