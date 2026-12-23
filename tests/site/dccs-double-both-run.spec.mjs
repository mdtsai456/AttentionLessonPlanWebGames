// 雙人賽道攔截：按下關卡提示的「繼續」後，兩位玩家的賽道都要動。
// 曾發生：心跳請求用 nativeSetTimeout 設逾時、卻用 clearTimeout 清除，原生計時器編號與 game-runtime
// 的排程編號重疊，誤刪其中一位玩家的 requestAnimationFrame，那一側停在「剩餘 60 秒」、按鍵也沒反應。
import { test, expect } from '@playwright/test';
import { DOUBLE, PLAYER1, PLAYER2, loginAs, recordWrites, mockReport, firstHalfRecord } from '../support/helpers.mjs';

const canvases = (page) => page.evaluate(() =>
  ['player1-game', 'player2-game'].map((id) => document.querySelector(`#${id} canvas`).toDataURL()));

for (const secondHalf of [false, true]) {
  test(`DCCS 雙人：${secondHalf ? '從第 4 關接續' : '從第 1 關開始'}，兩位玩家的畫面都會更新`, async ({ page }) => {
    await recordWrites(page);
    if (secondHalf) {
      await mockReport(page, {
        [PLAYER1.key]: [firstHalfRecord('DCCS', { mode: 'double', day: 3 })],
        [PLAYER2.key]: [firstHalfRecord('DCCS', { mode: 'double', day: 1 })],
      });
    }
    await loginAs(page, DOUBLE);
    await page.goto('DCCS/double.html');
    await expect(page.locator('.dccs-level-continue').first()).toBeVisible({ timeout: 30000 });
    await expect(page.locator('[data-screen="level"] .dccs-level-badge')).toHaveText(secondHalf ? '第 4 關' : '第 1 關');
    await page.locator('.dccs-level-continue').first().click();

    await page.waitForTimeout(500);
    const before = await canvases(page);
    await page.waitForTimeout(1500);
    const after = await canvases(page);
    expect(after[0], '玩家 1 的畫面停住了').not.toBe(before[0]);
    expect(after[1], '玩家 2 的畫面停住了').not.toBe(before[1]);
  });
}
