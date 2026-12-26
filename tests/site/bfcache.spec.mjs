// 登出後按上一頁時，Chrome 會從 bfcache 還原頁面，不重新執行 script。
/* global authProbe -- 測試自己掛在頁面 window 上的計數器，在 page.evaluate 裡讀 */
import { test, expect } from "@playwright/test";
import { DCCS_PAGE } from "../support/site.mjs";
import { DOUBLE, HOME_URL, PLAYER1, STUDENT, TEACHER, loginAs, waitForPageScripts, storedTokens, storedIdentity, gamePlayers, leaveDialog } from "../support/helpers.mjs";

// Playwright 預設使用 --disable-back-forward-cache。舊版 headless 也不支援 bfcache。
test.use({
  // 有些公司電腦不准執行 Playwright 下載的 chrome.exe；E2E_BFCACHE_CHANNEL=chrome 改用已安裝的 Chrome。
  channel: process.env.E2E_BFCACHE_CHANNEL || "chromium",
  launchOptions: { ignoreDefaultArgs: ["--disable-back-forward-cache"] },
});

/** 記錄每次 pageshow，確認頁面從 bfcache 還原。 */
async function trackPageshow(page) {
  const shows = [];
  await page.addInitScript(() => {
    addEventListener("pageshow", (event) => {
      console.log(`pageshow ${location.pathname} ${event.persisted}`);
    });
  });
  page.on("console", (message) => {
    const match = /^pageshow (\S+) (true|false)$/.exec(message.text());
    if (match) shows.push({ path: match[1], persisted: match[2] === "true" });
  });
  return shows;
}

test("學生在 Select 登出後按上一頁，不會停在還原的 Select", async ({ page }) => {
  const shows = await trackPageshow(page);
  await loginAs(page, STUDENT);
  await page.goto("Select/index.html");
  // 登出按鈕的事件由 Select/app.js 掛上，要等它載完再按。
  await waitForPageScripts(page);

  await page.click("#logout-btn");
  await page.click(".webgame-leave-confirm__leave");
  await expect(page).toHaveURL(HOME_URL);
  await page.waitForTimeout(500);

  await page.goBack({ waitUntil: "commit" });
  await page.waitForTimeout(1000);

  // 須先確認 Select 從 bfcache 還原，才能驗證本測試的行為。
  expect(shows).toContainEqual({ path: "/Select/index.html", persisted: true });
  await expect(page).toHaveURL(HOME_URL);
});

test("學生仍登入時從教學頁按上一頁，留在還原的 Select", async ({ page }) => {
  const shows = await trackPageshow(page);
  await loginAs(page, STUDENT);
  await page.goto("Select/index.html");
  await page.locator("#game-list [data-select-game]").first().click();
  await page.click("#enter-btn");
  await expect(page).toHaveURL(/\/tutorial\.html$/);
  await page.waitForTimeout(500);

  await page.goBack({ waitUntil: "commit" });
  await page.waitForTimeout(1000);

  expect(shows).toContainEqual({ path: "/Select/index.html", persisted: true });
  await expect(page).toHaveURL(/\/Select\/index\.html$/);
});

for (const loggedOut of [true, false]) {
  test(`DCCS 從 bfcache 還原：${loggedOut ? "已登出者回 Home" : "仍登入者正常顯示"}`, async ({ page }) => {
    const shows = await trackPageshow(page);
    await loginAs(page, STUDENT);
    await page.goto(DCCS_PAGE);
    await expect(page.locator("#game-root canvas")).toBeVisible();

    // 不攔截請求，保留真正的 bfcache；離開遊戲後在 Home 模擬清除登入資料。
    await page.goto("Home/index.html");
    if (loggedOut) await page.evaluate(() => sessionStorage.clear());

    await page.goBack({ waitUntil: "commit" });
    await expect.poll(() => shows).toContainEqual({ path: `/${DCCS_PAGE}`, persisted: true });

    if (loggedOut) {
      await expect(page).toHaveURL(HOME_URL);
    } else {
      await expect(page).toHaveURL(/\/DCCS\/single\.html$/);
      await expect(page.locator("#game-root canvas")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.style.visibility)).not.toBe("hidden");
    }
  });
}

// 確定離開時停用「離開」、停住遊戲時鐘、放掉遊戲鎖；從上一頁回來要恢復，不能卡住，也要重新取鎖。
test('DCCS 確定離開後按上一頁回來：遊戲繼續，重新取遊戲鎖，「離開」還能再用', async ({ page }) => {
  const shows = await trackPageshow(page);
  let acquires = 0;
  page.on('request', (request) => { if (request.url().endsWith('/api/game-lock/acquire')) acquires += 1; });
  await loginAs(page, STUDENT);
  await page.goto(DCCS_PAGE);
  await expect(page.locator('.dccs-level-continue')).toBeVisible();
  const leave = async () => {
    await page.locator('#leave-btn').click();
    await leaveDialog(page).getByRole('button', { name: '離開' }).click();
    await expect(page).toHaveURL(/\/Select\/index\.html$/);
  };
  await leave();
  await page.goBack({ waitUntil: 'commit' });
  await expect.poll(() => shows).toContainEqual({ path: `/${DCCS_PAGE}`, persisted: true });
  await expect.poll(() => page.evaluate(() => window.WebGameRuntime.paused)).toBe(false);
  // 離開時鎖已經放掉；還原的遊戲接著玩，沒有再取鎖的話另一個分頁可以同時玩同一款。
  await expect.poll(() => acquires).toBe(2);
  await leave();
});

for (const path of ['Select/index.html', DCCS_PAGE, 'DAT/double.html', 'Teacher_platform/index.html']) {
  test(`${path} bfcache 後端撤銷 token 時回 Home`, async ({ page, request }) => {
    const shows = await trackPageshow(page);
    await loginAs(page, path.startsWith('Teacher_platform/') ? TEACHER : path.includes('double') ? DOUBLE : STUDENT);
    await page.goto(path);
    // 選遊戲頁、老師平台沒有 game-runtime.js（只載在遊戲頁），等功能腳本全部載完。
    await waitForPageScripts(page);
    const token = (await storedTokens(page)).at(-1);
    await page.goto('Home/index.html');
    await request.get(`/__test/revoke?token=${encodeURIComponent(token)}`);
    await page.goBack({ waitUntil: 'commit' });
    await expect.poll(() => shows).toContainEqual({ path: '/' + path, persisted: true });
    await expect(page).toHaveURL(HOME_URL);
    expect(await storedIdentity(page)).toBeNull();
  });
}

// 頁面時間用假時鐘，只在 runFor 時前進；返回後的重新驗證由假後端擋住，等測試 release 才回。
// 量到的遊戲時間只取決於測試推進多少，不受機器快慢影響（#229）。
test('bfcache 等待後端驗證時凍結輸入、計時與成績，成功後保留狀態', async ({ page, request }) => {
  const shows = await trackPageshow(page);
  // 要在開遊戲頁之前裝：game-runtime.js 一載入就記下當時的 performance.now 與 setTimeout。
  await page.clock.install();
  await loginAs(page, STUDENT);
  await page.goto('DAT/single.html');
  await waitForPageScripts(page);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  const start = await page.evaluate(() => {
    window.authProbe = { count: 0, input: 0, time: 0, clicks: 0 };
    setInterval(() => { authProbe.count++; authProbe.time = WebGameRuntime.now(); }, 20);
    addEventListener('keydown', () => authProbe.input++);
    addEventListener('click', () => authProbe.clicks++);
    return WebGameRuntime.now();
  });
  const probe = () => page.evaluate(() => ({ ...authProbe }));
  await page.clock.runFor(100);
  const snapshot = await probe();
  // 遊戲的排程與時鐘都跟著假時鐘走。
  expect(snapshot).toMatchObject({ count: 5, time: start + 100 });

  const token = (await storedTokens(page)).at(-1);
  await page.goto('Home/index.html');
  await request.get(`/__test/hold?token=${encodeURIComponent(token)}`);
  await page.goBack({ waitUntil: 'commit' });
  await expect.poll(() => shows).toContainEqual({ path: '/DAT/single.html', persisted: true });
  expect(await page.evaluate(() => document.documentElement.style.visibility)).toBe('hidden');
  const frozen = await probe();
  await page.keyboard.press('ArrowRight');
  const blocked = await page.evaluate(async () => {
    document.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    try { await WebGameApi.submitSession({ data: { grade: 'G9', caseId: 'S99', school: 'TEST', mode: 'single' } }); return false; }
    catch { return true; }
  });
  expect(blocked).toBe(true);
  // 驗證還沒回來：時間過了 400 ms，排程一次都不跑，遊戲時鐘停在離開時。
  await page.clock.runFor(400);
  expect(await probe()).toEqual(frozen);
  expect(await page.evaluate(() => WebGameRuntime.now())).toBe(snapshot.time);

  await request.get(`/__test/release?token=${encodeURIComponent(token)}`);
  await expect.poll(() => page.evaluate(() => !!window.WebGameAuth.active)).toBe(true);
  await page.clock.runFor(100);
  const resumed = await probe();
  // 驗證完成後照常計時：等驗證的 400 ms 不算進遊戲時間。
  expect(resumed.count).toBe(snapshot.count + 5);
  expect(resumed.time - snapshot.time).toBe(100);
  expect(resumed.input).toBe(0);
  expect(resumed.clicks).toBe(0);
});

// 上一則在 CI 上偶爾會在功能腳本還沒載完時就離開：腳本在返回後才載完，前一次載入接著恢復遊戲，
// 重新驗證還沒完成計時就在跑。真的 bfcache 抓不準請求何時回來，這裡攔住最後一支腳本與重新驗證，
// 用 pagehide／pageshow 事件模擬離開與返回（攔截請求會停用 bfcache）。
test('功能腳本還沒載完就離開、從 bfcache 回來：重新驗證完成前，前一次載入不會讓遊戲繼續跑', async ({ page }) => {
  let releaseScript;
  const scriptGate = new Promise((resolve) => { releaseScript = resolve; });
  await page.route('**/TGame/single.js', async (route) => { await scriptGate; await route.continue(); });
  const auth = { hold: false, held: [] };
  await page.route('**/api/auth/me', (route) => (auth.hold ? auth.held.push(route) : route.fallback()));
  await loginAs(page, STUDENT);
  // 攔著的腳本會延後 load 事件，只等 DOM。
  await page.goto('TGame/single.html', { waitUntil: 'domcontentloaded' });
  // 最後一支 single.js 已經插入，被攔著還沒載完。
  await expect.poll(() => page.evaluate(() => !!window.WebGameRuntime
    && !document.querySelector('script[type="application/x-webgame-script"]'))).toBe(true);

  auth.hold = true;
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await expect.poll(() => auth.held.length).toBe(1);
  releaseScript();
  await gamePlayers(page);
  expect(await page.evaluate(() => window.WebGameRuntime.paused)).toBe(true);

  auth.hold = false;
  for (const route of auth.held) await route.fallback();
  await expect.poll(() => page.evaluate(() => window.WebGameRuntime.paused)).toBe(false);
});

test("從 bfcache 回到 Select 時重讀進度：剛打完的那一款馬上是完成", async ({ page }) => {
  const shows = await trackPageshow(page);
  await loginAs(page, STUDENT);
  await page.goto("Select/index.html");
  await waitForPageScripts(page);
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    // 不能用 page.route：攔截請求會停用 bfcache。只看有沒有再讀一次。
    const original = window.fetch;
    window.reportReads = 0;
    window.fetch = (input, init) => { if (String(input).includes("/report")) window.reportReads += 1; return original(input, init); };
  });
  await page.locator("#game-list [data-select-game]").first().click();
  await page.click("#enter-btn");
  await expect(page).toHaveURL(/\/tutorial\.html$/);
  await page.waitForTimeout(500);
  await page.goBack({ waitUntil: "commit" });
  await expect.poll(() => shows).toContainEqual({ path: "/Select/index.html", persisted: true });
  await expect.poll(() => page.evaluate(() => window.reportReads)).toBe(1);
  await expect(page.locator("#game-list .is-selected")).toHaveCount(1);
});

test("從 bfcache 回到 Select 時，玩那一局留下的待送成績馬上補送，提醒跟著更新", async ({ page }) => {
  const shows = await trackPageshow(page);
  await loginAs(page, STUDENT);
  await page.goto("Select/index.html");
  await waitForPageScripts(page);
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    // 不能用 page.route：攔截請求會停用 bfcache。
    const original = window.fetch;
    window.posted = [];
    window.fetch = (input, init) => {
      if (!String(input).endsWith("/api/sessions")) return original(input, init);
      window.posted.push(JSON.parse(init.body).data.submissionId);
      return Promise.resolve(new Response('{"sessionId":"x"}', { status: 201 }));
    };
  });
  await page.locator("#game-list [data-select-game]").first().click();
  await page.click("#enter-btn");
  await expect(page).toHaveURL(/\/tutorial\.html$/);
  await page.evaluate(({ grade, caseId, school }) => {
    const pending = (id, owner) => localStorage.setItem(`webgame_pending_${id}`, JSON.stringify({
      lessonId: "1140908_IM", ticket: "t", data: { ...owner, submissionId: id, currentDay: 1, mode: "single", startTime: 1, endTime: 2, stats: [] },
    }));
    pending("mine", { grade, caseId, school });
    pending("theirs", { grade, caseId: "OTHER", school });
  }, PLAYER1);
  await page.waitForTimeout(500);

  await page.goBack({ waitUntil: "commit" });
  await expect.poll(() => shows).toContainEqual({ path: "/Select/index.html", persisted: true });
  await expect.poll(() => page.evaluate(() => window.posted)).toEqual(["mine"]);
  await expect(page.locator("#unsent-text")).toContainText("這台電腦有 1 筆成績");
});
