// 功能腳本載入途中的登入驗證。各頁沒登入、登入失效時進不去，在 authorization.spec.mjs。
import { test, expect } from "@playwright/test";
import { STUDENT, gamePlayers, loginAs, waitForPageScripts } from "../support/helpers.mjs";

// 功能腳本還沒載完時又重新驗證登入（例如登入剛好到期，#55）。重新驗證會把頁面藏起來並暫停遊戲時鐘，
// 但開始時 game-runtime.js 還沒載完，沒有時鐘可以暫停；之後才載完的話，驗證還沒完成、頁面藏著，
// 遊戲就已經開局在跑。腳本載完時頁面還藏著就要補上暫停，驗證完成後照常恢復，不會一直停住。
// 這裡刻意在腳本載完前操作（攔住 game-runtime.js 與重新驗證）；bfcache.spec 有從上一頁回來的同類情況。
test("功能腳本載入中重新驗證登入：驗證完成前遊戲時鐘不會開始走，完成後恢復", async ({ page }) => {
  let releaseScript;
  const scriptGate = new Promise((resolve) => { releaseScript = resolve; });
  await page.route("**/shared/game-runtime.js", async (route) => { await scriptGate; await route.continue(); });
  const auth = { hold: false, held: [] };
  await page.route("**/api/auth/me", (route) => (auth.hold ? auth.held.push(route) : route.fallback()));
  await loginAs(page, STUDENT);
  // 攔著的腳本會延後 load 事件，只等 DOM。
  await page.goto("TGame/single.html", { waitUntil: "domcontentloaded" });
  // 第一次驗證已通過、開始載功能腳本：game-runtime.js 已經插入，被攔著還沒載完。
  await expect.poll(() => page.evaluate(() => window.WebGameAuth.mode !== null
    && !document.querySelector('script[type="application/x-webgame-script"][data-src*="game-runtime.js"]'))).toBe(true);
  expect(await page.evaluate(() => typeof window.WebGameRuntime)).toBe("undefined");

  auth.hold = true;
  await page.evaluate(() => { void window.WebGameAuth.revalidate(); });
  await expect.poll(() => auth.held.length).toBe(1);
  releaseScript();
  // 其餘功能腳本都載完、遊戲已經初始化，重新驗證還卡著：遊戲時鐘要停著。
  await expect.poll(() => page.evaluate(() => !document.querySelector('script[type="application/x-webgame-script"]'))).toBe(true);
  await gamePlayers(page);
  expect(await page.evaluate(() => document.documentElement.style.visibility)).toBe("hidden");
  expect(await page.evaluate(() => window.WebGameRuntime.paused)).toBe(true);

  auth.hold = false;
  for (const route of auth.held) await route.fallback();
  await waitForPageScripts(page);
  await expect.poll(() => page.evaluate(() => window.WebGameRuntime.paused)).toBe(false);
});
