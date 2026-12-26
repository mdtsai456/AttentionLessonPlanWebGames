// 提示畫面期間賽道停著，不必每一格重畫；但改視窗大小會清空畫布，要立刻補畫。
import { test, expect } from '@playwright/test';
import { STUDENT, loginAs } from '../support/helpers.mjs';

/** 畫布中央一小塊有沒有畫東西（透明就是空的）。 */
const painted = (page) => page.evaluate(() => {
  const canvas = document.querySelector('canvas');
  const { data } = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height * 0.8, 8, 8);
  return data.some((value, index) => index % 4 === 3 && value > 0);
});

test('遊戲進行中與離開確認開著時改視窗大小，賽道都不會變成空白', async ({ page }) => {
  await loginAs(page, STUDENT);
  await page.goto('DCCS/single.html');
  await page.click('.dccs-level-continue');
  await expect.poll(() => painted(page)).toBe(true);
  await page.setViewportSize({ width: 1100, height: 720 });
  await expect.poll(() => painted(page)).toBe(true);

  await page.click('.btn-leave');
  await expect(page.locator('.webgame-leave-confirm')).toBeVisible();
  const width = await page.evaluate(() => document.querySelector('canvas').width);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(() => page.evaluate(() => document.querySelector('canvas').width)).not.toBe(width);
  expect(await painted(page)).toBe(true);
});
