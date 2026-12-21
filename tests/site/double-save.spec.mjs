/* global saveBoth, session -- TGame/double.js 的頂層函式與變數，在 page.evaluate 裡讀 */
import { test, expect } from '@playwright/test';
import { DOUBLE, loginAs, recordWrites, storedTokens } from '../support/helpers.mjs';
for (const name of ['DAT', 'EFT', 'TGame', 'DCCS']) {
  test(`${name} 雙人各送正確學生及搭檔 token`, async ({ page }) => {
    const writes = await recordWrites(page);
    await loginAs(page, DOUBLE);
    const path = name === 'DAT' ? 'DAT/double.html?mode=game' : name === 'EFT' ? 'EFT/double.html' : name === 'TGame' ? 'TGame/double.html' : 'DCCS/double.html?sessionSeconds=5';
    await page.goto(path);
    await expect.poll(() => page.evaluate(() => !!window.WebGameApi && !!window.WebGameRuntime)).toBe(true);
    const tokens = await storedTokens(page);
    if (name === 'DAT') {
      // 兩位玩家的 submissionId 在 startGame() 才產生，要等素材預載完、兩邊都進正式模式。
      await page.waitForFunction(() => document.querySelectorAll('[data-ui="field"][data-mode="game"]').length === 2);
      await page.evaluate(async () => {
        // 用頁面實際載入的 double.js 網址，才會拿到同一個模組實例；
        // 網址不同會另外載入一份從未開局的 players。
        const { players } = await import(document.querySelector('script[type="module"][src="double.js"]').src);
        await Promise.all(players.map((player) => player.saveRun(3)));
      });
    } else if (name === 'EFT') {
      // double.js 是最後載入的 module，submissionId 在兩位玩家開局（startSession）時才產生。
      // 沒等的話 double.js 的 <script> 可能還沒插進頁面（querySelector 拿到 null），或送出沒有 submissionId 的成績（#257）。
      // 開局前要等圖片載完、查前半紀錄（最多 5 秒）。
      await expect.poll(() => page.evaluate(async () => {
        const script = document.querySelector('script[type="module"][src*="double.js"]');
        if (!script) return false;
        const { players } = await import(script.src);
        return players.every((player) => player.isPlaying());
      }), { timeout: 20_000 }).toBe(true);
      await page.evaluate(async () => {
        const { players } = await import(document.querySelector('script[type="module"][src*="double.js"]').src);
        await Promise.all(players.map((player) => player.saveRun(3)));
      });
    } else if (name === 'TGame') {
      // 同 score-outbox.spec.mjs：等 startGame() 產生這一局的 submissionId 才存（#257）。
      await page.waitForFunction(() => typeof session === 'object' && Boolean(session.playId));
      await page.evaluate(() => saveBoth(3));
    } else {
      await expect(page.locator('#player1-game canvas')).toBeVisible();
      // 先確認第 1 關提示。除錯場次在 5 秒後，透過結算流程送出兩筆成績。
      await page.click("#shared-continue");
    }
    await expect.poll(() => writes.filter((request) => /\/api\/sessions$/.test(request.url)).length, { timeout: 12000 }).toBe(2);
    const sessions = writes.filter((request) => /\/api\/sessions$/.test(request.url));
    for (const request of sessions) {
      const slot = request.body.data.caseId === 'S99' ? 0 : 1;
      expect(request.body.data).toMatchObject(slot === 0 ? { grade: 'G9', caseId: 'S99', school: 'TEST', mode: 'double' } : { grade: 'G8', caseId: 'S88', school: 'TEST', mode: 'double' });
      expect(request.headers.authorization).toBe('Bearer ' + tokens[slot]);
      expect(request.headers['x-partner-authorization']).toBe('Bearer ' + tokens[1 - slot]);
    }
  });
}
