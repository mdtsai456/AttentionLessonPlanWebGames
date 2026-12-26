// 同帳號雙分頁玩同一款遊戲的鎖定：見 docs/adr/0006-game-lock.md。
/* global state -- IM/app.js 的頂層變數，在 page.evaluate 裡讀 */
import { test, expect } from "@playwright/test";
import { STUDENT, DOUBLE, loginAs, startedPlayers } from "../support/helpers.mjs";

/** 攔截 /api/game-lock/*，記錄每次呼叫並回傳指定的狀態碼。 */
async function stubGameLock(page, { acquireStatus = 200, heartbeatStatus = 204 } = {}) {
  const calls = [];
  await page.route("**/api/game-lock/acquire", (route) => {
    calls.push({ path: "acquire", body: route.request().postDataJSON(), headers: route.request().headers() });
    if (acquireStatus === 409) {
      return route.fulfill({ status: 409, contentType: "application/json", body: '{"detail":"此遊戲已在另一個分頁進行中"}' });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: '{"lockId":"lock-abc"}' });
  });
  await page.route("**/api/game-lock/heartbeat", (route) => {
    calls.push({ path: "heartbeat", body: route.request().postDataJSON() });
    if (heartbeatStatus === 409) {
      return route.fulfill({ status: 409, contentType: "application/json", body: '{"detail":"已在另一個分頁繼續這款遊戲"}' });
    }
    return route.fulfill({ status: 204, body: "" });
  });
  await page.route("**/api/game-lock/release", (route) => {
    calls.push({ path: "release", body: route.request().postDataJSON() });
    return route.fulfill({ status: 204, body: "" });
  });
  return calls;
}

test("進入遊戲會呼叫 acquire，帶正確的 gameId", async ({ page }) => {
  const calls = await stubGameLock(page);
  await loginAs(page, STUDENT);

  await page.goto("IM/single.html");
  await page.waitForFunction(() => typeof state !== "undefined" && state.task);

  expect(calls.filter((c) => c.path === "acquire")).toHaveLength(1);
  expect(calls[0].body).toEqual({ gameId: "IM" });
  expect(calls[0].headers.authorization).toMatch(/^Bearer student-token\./);
});

test("acquire 回 409 時顯示提示並暫停遊戲，不能繼續作答", async ({ page }) => {
  await stubGameLock(page, { acquireStatus: 409 });
  await loginAs(page, STUDENT);

  await page.goto("IM/single.html");

  await expect(page.locator(".webgame-game-lock")).toBeVisible();
  await expect(page.locator(".webgame-game-lock p")).toHaveText("此遊戲已在另一個分頁進行中，請先關閉該分頁再繼續。");
  expect(await page.evaluate(() => window.WebGameRuntime.paused)).toBe(true);
  // 題目卡在提示後面出現，不能把焦點搶走。
  await expect(page.locator("#problem-panel")).toBeVisible();
  await expect(page.locator(".webgame-game-lock .dialog")).toBeFocused();
});

test("acquire 回 409 的提示有出口：可重新載入再取鎖，或返回選遊戲", async ({ page }) => {
  let acquireStatus = 409;
  await page.route("**/api/game-lock/acquire", (route) =>
    acquireStatus === 409
      ? route.fulfill({ status: 409, contentType: "application/json", body: '{"detail":"此遊戲已在另一個分頁進行中"}' })
      : route.fulfill({ status: 200, contentType: "application/json", body: '{"lockId":"lock-abc"}' }));
  await page.route("**/api/game-lock/release", (route) => route.fulfill({ status: 204, body: "" }));
  await page.route("**/api/game-lock/heartbeat", (route) => route.fulfill({ status: 204, body: "" }));
  await loginAs(page, STUDENT);
  await page.goto("IM/single.html");
  const blocked = page.locator(".webgame-game-lock");
  await expect(blocked.getByRole("button", { name: "返回選遊戲" })).toBeVisible();

  // 另一個分頁關掉後，重新載入就能進遊戲。
  acquireStatus = 200;
  await blocked.getByRole("button", { name: "重新載入" }).click();
  await page.waitForFunction(() => typeof state !== "undefined" && state.task);
  await expect(blocked).toHaveCount(0);
});

test("acquire 回 409 時按「返回選遊戲」回到選遊戲頁", async ({ page }) => {
  await stubGameLock(page, { acquireStatus: 409 });
  await loginAs(page, STUDENT);
  await page.goto("IM/single.html");

  await page.locator(".webgame-game-lock").getByRole("button", { name: "返回選遊戲" }).click();
  await expect(page).toHaveURL(/Select\/index\.html/);
});

test("心跳逾時被換掉後，下一次心跳回 409 會顯示提示並暫停", async ({ page }) => {
  await page.clock.install();
  await stubGameLock(page, { heartbeatStatus: 409 });
  await loginAs(page, STUDENT);

  await page.goto("IM/single.html");
  await page.waitForFunction(() => typeof state !== "undefined" && state.task);
  await page.clock.runFor(10001);

  await expect(page.locator(".webgame-game-lock")).toBeVisible();
  await expect(page.locator(".webgame-game-lock p")).toHaveText("已在另一個分頁繼續這款遊戲。");
});

test("提示在遊戲中途跳出來時，正在按的 Enter、空白鍵不會按下「重新載入」；按 Tab 才到按鈕", async ({ page }) => {
  await page.clock.install();
  await stubGameLock(page, { heartbeatStatus: 409 });
  await loginAs(page, STUDENT);
  await page.goto("IM/single.html");
  await page.locator("#start-stage-btn").press("Enter");
  await page.waitForFunction(() => state.stageLive);
  await page.clock.runFor(10001);
  const blocked = page.locator(".webgame-game-lock");
  await expect(blocked.getByRole("alertdialog")).toBeFocused();

  await page.evaluate(() => { window.stillHere = true; });
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.stillHere)).toBe(true);

  await page.keyboard.press("Tab");
  await expect(blocked.getByRole("button", { name: "重新載入" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(blocked.getByRole("button", { name: "返回選遊戲" })).toBeFocused();
});

test("「無法繼續」開著時，後面的開始畫面搶不走焦點，按 Enter 不會開始遊戲", async ({ page }) => {
  await stubGameLock(page, { acquireStatus: 409 });
  await loginAs(page, STUDENT);
  await page.goto("EFT/single.html");
  await expect(page.locator("#stage-clear")).toBeVisible();
  const dialog = page.locator(".webgame-game-lock .dialog");
  await expect(dialog).toBeFocused();
  // 遊戲自己的畫面之後再搶一次也一樣。
  await page.evaluate(() => document.querySelector("#stage-clear button").focus());
  await expect(dialog).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#stage-clear")).toBeVisible();
});

test("離開確認框開著時被別的分頁接走：焦點與按鍵都歸後開的「無法繼續」", async ({ page }) => {
  await page.clock.install();
  await stubGameLock(page, { heartbeatStatus: 409 });
  await loginAs(page, STUDENT);
  await page.goto("IM/single.html");
  await page.waitForFunction(() => typeof state !== "undefined" && state.task);
  await page.evaluate(() => { window.confirmLeave(); });
  await expect(page.locator(".webgame-leave-confirm")).toHaveCount(1);
  await page.clock.runFor(10001);

  const blocked = page.locator(".webgame-game-lock");
  await expect(blocked.getByRole("alertdialog")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(blocked.getByRole("button", { name: "重新載入" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".webgame-leave-confirm")).toHaveCount(2);
});

test("遊戲暫停時（例如離開確認框開著）心跳照常送出，鎖不會被別的分頁拿走", async ({ page }) => {
  await page.clock.install();
  const calls = await stubGameLock(page);
  await loginAs(page, STUDENT);

  await page.goto("IM/single.html");
  await page.waitForFunction(() => typeof state !== "undefined" && state.task);
  await expect.poll(() => calls.some((c) => c.path === "acquire")).toBe(true);
  await page.evaluate(() => window.WebGameRuntime.pause("test"));

  for (let beat = 1; beat <= 3; beat += 1) {
    await page.clock.runFor(10001);
    await expect.poll(() => calls.filter((c) => c.path === "heartbeat").length).toBe(beat);
  }
});

test("取鎖回應回來前就離開頁面，鎖一回來就立刻放掉", async ({ page }) => {
  const calls = [];
  let answerAcquire;
  await page.route("**/api/game-lock/acquire", (route) => {
    calls.push({ path: "acquire" });
    answerAcquire = () => route.fulfill({ status: 200, contentType: "application/json", body: '{"lockId":"lock-late"}' });
  });
  await page.route("**/api/game-lock/release", (route) => {
    calls.push({ path: "release", body: route.request().postDataJSON() });
    return route.fulfill({ status: 204, body: "" });
  });
  await page.route("**/api/game-lock/heartbeat", (route) => route.fulfill({ status: 204, body: "" }));
  await loginAs(page, STUDENT);

  await page.goto("IM/single.html");
  await expect.poll(() => typeof answerAcquire).toBe("function");
  await page.evaluate(() => window.WebGameLock.release());
  await answerAcquire();

  await expect.poll(() => calls.find((c) => c.path === "release")).toEqual({
    path: "release",
    body: { gameId: "IM", lockId: "lock-late" },
  });
});

test("確定離開時會送 release，帶正確的 gameId 與 lockId", async ({ page }) => {
  const calls = await stubGameLock(page);
  await loginAs(page, STUDENT);
  await page.goto("IM/single.html");
  await page.waitForFunction(() => typeof state !== "undefined" && state.task);
  await expect.poll(() => calls.some((c) => c.path === "acquire")).toBe(true);

  await page.evaluate(() => window.leaveTo("../Select/index.html"));

  await expect.poll(() => calls.find((c) => c.path === "release")).toEqual({
    path: "release",
    body: { gameId: "IM", lockId: "lock-abc" },
  });
});

test("雙人模式：兩位玩家各自用自己的 token 取鎖", async ({ page }) => {
  const calls = await stubGameLock(page);
  await loginAs(page, DOUBLE);

  await page.goto("TGame/double.html");
  await startedPlayers(page, "TGame", 2);

  const acquireCalls = calls.filter((c) => c.path === "acquire");
  expect(acquireCalls).toHaveLength(2);
  const tokens = acquireCalls.map((c) => c.headers.authorization).sort();
  expect(tokens[0]).toMatch(/^Bearer student-token\./);
  expect(tokens[1]).toMatch(/^Bearer student2-token\./);
  acquireCalls.forEach((c) => expect(c.body).toEqual({ gameId: "TGame" }));
});
