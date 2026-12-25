// 每個說明頁都有「返回選遊戲」，選錯遊戲不必按瀏覽器的上一頁。
// 兩種模式共用的說明頁只顯示這個模式的操作說明與開始鈕。
import { test, expect } from '@playwright/test';
import { STUDENT, DOUBLE, loginAs } from '../support/helpers.mjs';
import { GUARDED_PAGES, DOUBLE_PAGES, SHARED_TUTORIALS } from '../support/site.mjs';

const isTutorial = (path) => /tutorial\.html$/.test(path);
const tutorials = [
  ...GUARDED_PAGES.filter(isTutorial).map((path) => [path, '單人', STUDENT, '#single-stage']),
  ...DOUBLE_PAGES.filter(isTutorial).map((path) => [path, '雙人', DOUBLE, '#dual-stage']),
  ...SHARED_TUTORIALS.map((path) => [path, '雙人', DOUBLE, '#dual-stage']),
];

test('五款遊戲的單人說明與四款的雙人說明都列入測試', () => {
  expect(tutorials).toHaveLength(9);
});

for (const [path, label, session, stage] of tutorials) {
  test(`${path}（${label}）：按「返回選遊戲」回到 Select，仍保持登入`, async ({ page }) => {
    await loginAs(page, session);
    await page.goto(path);
    const back = page.getByRole('link', { name: '返回選遊戲' });
    await expect(back).toBeVisible();
    await back.click();
    await expect(page).toHaveURL(/\/Select\/index\.html$/);
    await expect(page.locator(stage)).toBeVisible();
  });
}

for (const path of SHARED_TUTORIALS) {
  for (const [mode, other, session] of [['single', 'double', STUDENT], ['double', 'single', DOUBLE]]) {
    test(`${path}：${mode} 登入只顯示這個模式的說明，開始鈕連到 ${mode}.html`, async ({ page }) => {
      await loginAs(page, session);
      await page.goto(path);
      // 先等這個模式的內容出現（驗證完成、設好模式），再確認另一個模式的都不顯示。
      for (const element of await page.locator(`[data-only="${mode}"]`).all()) await expect(element).toBeVisible();
      for (const element of await page.locator(`[data-only="${other}"]`).all()) await expect(element).toBeHidden();
      const starts = await page.locator('.action-buttons a:visible:not(.btn-back)').evaluateAll(
        (links) => links.map((link) => link.getAttribute('href')),
      );
      expect(starts.length).toBeGreaterThan(0);
      for (const href of starts) expect(href).toMatch(new RegExp(`^${mode}\\.html(?:\\?|$)`));
    });
  }
}

for (const [path, label, session] of tutorials) {
  test(`${path}（${label}）：操作說明寫了不用鍵盤怎麼玩`, async ({ page }) => {
    await loginAs(page, session);
    await page.goto(path);
    // 單人一塊說明；雙人兩位玩家各一塊，每塊都要寫。
    const blocks = session === DOUBLE ? page.locator('.player-card') : page.locator('.rule-box').first();
    await expect(blocks).toHaveText(Array(session === DOUBLE ? 2 : 1).fill(/點/));
  });
}
