// 五款遊戲上方的資訊列、旁邊的進度條與「離開」：位置和樣子相同，不互相蓋住、不超出畫面。
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, loginAs, waitForPageScripts } from '../support/helpers.mjs';

const SIZES = { 平板橫放: [1024, 768], 平板直放: [768, 1024], 電腦: [1440, 900], 矮視窗: [1280, 620] };
const GAMES = ['DCCS', 'DAT', 'EFT', 'TGame', 'IM'];

/** 資訊列的每一格換成最長的內容，再找出互相蓋住或超出畫面的東西。 */
function clashes() {
  for (const box of document.querySelectorAll('.hud-box')) {
    if (/分$/.test(box.textContent)) box.textContent = '120 分';
  }
  const parts = ['.hud-pill', '.btn-leave', '.progress-panel', '.webgame-audio-toggle', '.direction', '.capture', '.movement',
    '.question-panel', '.bubble', '.minimap-wrap', '.backpack']
    .flatMap((name) => [...document.querySelectorAll(name)].filter((el) => el.checkVisibility()).map((el) => [name, el.getBoundingClientRect()]));
  const found = parts.filter(([, r]) => r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight).map(([name]) => `超出畫面：${name}`);
  parts.forEach(([a, p], index) => parts.slice(index + 1).forEach(([b, q]) => {
    if (a === b && a !== '.hud-pill') return;
    if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1
      && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1) found.push(`重疊：${a}／${b}`);
  }));
  return found;
}

for (const game of GAMES) for (const mode of game === 'IM' ? ['single'] : ['single', 'double']) {
  test(`${game} ${mode}：分數、關卡、剩餘時間與離開`, async ({ page }) => {
    await loginAs(page, mode === 'double' ? DOUBLE : STUDENT);
    await page.goto(`${game}/${mode}.html`);
    await waitForPageScripts(page);
    // 賽道攔截的資訊列在按了開始之後才有。
    if (game === 'DCCS') await page.click('.dccs-level-continue');

    const bars = page.locator('.hud-bar');
    await expect(bars).toHaveCount(mode === 'double' ? 2 : 1);
    for (const [index, name] of (mode === 'double' ? ['玩家一', '玩家二'] : ['得分']).entries()) {
      const pills = bars.nth(index).locator('.hud-pill');
      await expect(pills.nth(0)).toHaveText(new RegExp(`^\\s*${name}.*\\s*0 分\\s*$`));
      await expect(pills.nth(1)).toHaveText(/^\s*關卡\s*1 \/ 6\s*$/);
      await expect(pills.nth(2)).toHaveText(/^\s*剩餘\s*\d+ 秒\s*$/);
    }
    for (const [label, [width, height]] of Object.entries(SIZES)) {
      // 勇闖迷宮雙人不支援直放，那時顯示暫停畫面。
      if (game === 'TGame' && mode === 'double' && width < height) continue;
      await page.setViewportSize({ width, height });
      await expect.poll(() => page.evaluate(clashes), label).toEqual([]);
      const leave = await page.locator('.btn-leave').boundingBox();
      expect(leave.y, `${label}：離開在上面`).toBeLessThan(40);
      expect(leave.x + leave.width, `${label}：離開在右邊`).toBeGreaterThan(width - 80);
    }
  });
}

test('賽道攔截：玩家二的進度條在右側，和玩家一左右對稱', async ({ page }) => {
  await loginAs(page, DOUBLE);
  await page.goto('DCCS/double.html');
  await page.click('.dccs-level-continue');
  const left = await page.locator('#player1-game .progress-panel').boundingBox();
  const right = await page.locator('#player2-game .progress-panel').boundingBox();
  const { width } = page.viewportSize();
  expect(left.x).toBeCloseTo(0, 0);
  expect(right.x + right.width).toBeCloseTo(width, 0);
});
