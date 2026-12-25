// 切到別的分頁或 App 時，每款遊戲的時間都停住：離開的時間不算關卡時間，也不算反應時間（shared/game-runtime.js）。
import { test, expect } from '@playwright/test';
import { STUDENT, loginAs, waitForPageScripts } from '../support/helpers.mjs';

// clock：畫面上的剩餘時間。賽道攔截畫在 canvas 上，只看遊戲時鐘。
const GAMES = [
  { page: 'EFT/single.html', clock: '[data-ui="round"]' },
  { page: 'TGame/single.html', clock: '.timer-box' },
  { page: 'IM/single.html', clock: '#timer-box', start: '#start-stage-btn' },
  { page: 'DAT/single.html', clock: '[data-ui="round"]' },
  { page: 'DCCS/single.html' },
];

for (const game of GAMES) {
  test(`${game.page}：切走 3 秒再回來，剩餘時間不變`, async ({ page }) => {
    await page.addInitScript(() => {
      let hidden = false;
      Object.defineProperty(document, 'hidden', { get: () => hidden });
      window.setHidden = (value) => {
        hidden = value;
        document.dispatchEvent(new Event('visibilitychange'));
      };
    });
    await loginAs(page, STUDENT);
    await page.goto(game.page);
    await waitForPageScripts(page);
    await page.waitForFunction(() => document.documentElement.classList.contains('webgame-images-ready'));
    if (game.start) await page.click(game.start);

    // 在頁面裡一次做完，測試程式和瀏覽器來回的時間不會算進去。
    const [before, after] = await page.evaluate(async (clock) => {
      const read = () => ({ now: window.WebGameRuntime.now(), text: clock ? document.querySelector(clock).textContent : '' });
      window.setHidden(true);
      const start = read();
      await new Promise((resolve) => window.WebGameTimers.setTimeout(resolve, 3000));
      const end = read();
      window.setHidden(false);
      return [start, end];
    }, game.clock ?? null);
    expect(after).toEqual(before);
    expect(await page.evaluate(() => window.WebGameRuntime.paused)).toBe(false);
  });
}
