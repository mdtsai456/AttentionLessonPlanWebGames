// 登入驗證須允許正常流程：學生從 Select 進入教學與遊戲，再返回 Select。
import { test, expect } from "@playwright/test";
import { STUDENT, loginAs } from "./helpers.mjs";

// doubleTutorial、double：雙人的說明頁與遊戲頁（指令出擊沒有雙人版）。
const GAMES = [
  { label: "賽道攔截", tutorial: "/Tutorial/DCCS_tutorial.html", game: "/DCCS_single/index.html",
    doubleTutorial: "/Tutorial/DCCS_double_tutorial.html", double: "/DCCS_double/index.html" },
  { label: "動物追擊令", tutorial: "/Tutorial/DAT_tutorial.html", game: "/DAT_single/DAT_single.html",
    doubleTutorial: "/Tutorial/DAT_double_tutorial.html", double: "/DAT_double/DAT_double.html" },
  { label: "漂浮泡泡", tutorial: "/EFT/tutorial.html", game: "/EFT/single.html",
    doubleTutorial: "/EFT/tutorial.html", double: "/EFT/double.html" },
  { label: "勇闖迷宮", tutorial: "/Tutorial/TGame_tutorial.html", game: "/TGame_single/index.html",
    doubleTutorial: "/Tutorial/TGame_double_tutorial.html", double: "/TGame_double/index.html" },
  { label: "指令出擊", tutorial: "/Tutorial/InstructionGame_tutorial.html", game: "/IM_single/index.html" },
];

for (const game of GAMES) {
  test(`學生走 Select → ${game.label} 教學 → 遊戲`, async ({ page }) => {
    await loginAs(page, STUDENT);
    await page.goto("Select/index.html");
    await page.locator("#game-list [data-select-game]", { hasText: game.label }).click();
    await page.click("#enter-btn");
    await expect(page).toHaveURL(new RegExp(`${game.tutorial}$`));

    // 綠色按鈕是「開始遊戲」或「不練習，直接挑戰」；兩種模式共用的說明頁只顯示這個模式的那個。
    await page.click("a.btn-green:visible");
    await page.waitForURL((url) => url.pathname === game.game);
    await page.waitForTimeout(1000);
    expect(new URL(page.url()).pathname).toBe(game.game);

    const canReturn = await page.evaluate(() => typeof window.returnToLobby === "function");
    if (canReturn) {
      await page.evaluate(() => window.returnToLobby());
      await expect(page).toHaveURL(/\/Select\/index\.html$/);
    }
  });
}

for (const game of GAMES.filter((game) => game.double)) {
  test(`雙人 Select → ${game.label} 教學 → 遊戲`, async ({ page }) => {
    const { DOUBLE } = await import('./helpers.mjs');
    await loginAs(page, DOUBLE);
    await page.goto('Select/index.html');
    for (const slot of [1, 2]) {
      await page.locator(`[data-game-list="${slot}"] [data-select-game]`, { hasText: game.label }).click();
      await page.click(`[data-enter="${slot}"]`);
    }
    await expect(page).toHaveURL(new RegExp(`${game.doubleTutorial}$`));
    await page.click('a.btn-green:visible');
    await page.waitForURL((url) => url.pathname === game.double);
    await expect.poll(() => page.evaluate(() => !!window.WebGameAuth?.active)).toBe(true);
  });
}
