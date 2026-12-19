// 雙人登入（issue #138）：任一位密碼錯時，兩位原本在別台電腦的登入都不受影響。
// 用一個有狀態的假後端，照 ADR 0005 的「新登入接手」：同一個帳號登入成功，原本的 token 就失效。
import { test, expect } from "@playwright/test";

const STUDENTS = {
  S001: { password: "pw-1", prefix: "student-token", studentKey: "G9_S99", grade: "G9", caseId: "S99", school: "TEST" },
  S002: { password: "pw-2", prefix: "student2-token", studentKey: "G8_S88", grade: "G8", caseId: "S88", school: "TEST" },
};

function fakeBackend() {
  const live = new Map(); // 帳號 → 目前有效的 token
  const calls = [];
  const expiry = () => new Date(Date.now() + 3600000).toISOString();
  const accountOf = (token) => [...live].find(([, value]) => value === token)?.[0];

  function grant(account) {
    const { password, prefix, ...student } = STUDENTS[account];
    const token = `${prefix}.${crypto.randomUUID()}`;
    live.set(account, token);
    return { token, ...student, expiresAt: expiry(), expiresIn: 3600 };
  }

  const json = (route, status, body) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

  async function install(context) {
    await context.addInitScript(() => { window.API_BASE_URL = location.origin + "/api"; });
    await context.route("**/api/auth/student/login", (route) => {
      const { account, password } = route.request().postDataJSON();
      calls.push(["login", account]);
      if (STUDENTS[account]?.password !== password) return json(route, 401, { detail: "帳號或密碼錯誤" });
      return json(route, 200, grant(account));
    });
    await context.route("**/api/auth/student/pair-login", (route) => {
      const { students } = route.request().postDataJSON();
      calls.push(["pair-login", ...students.map((s) => s.account)]);
      const wrong = students.findIndex((s) => STUDENTS[s.account]?.password !== s.password);
      if (wrong !== -1) return json(route, 401, { detail: "帳號或密碼錯誤", player: wrong + 1 });
      return json(route, 200, { students: students.map((s) => grant(s.account)) });
    });
    await context.route("**/api/auth/me", (route) => {
      const token = (route.request().headers().authorization || "").replace(/^Bearer /, "");
      const account = accountOf(token);
      if (!account) return json(route, 401, { detail: "請重新登入" });
      const { password, prefix, ...student } = STUDENTS[account];
      return json(route, 200, { role: "student", ...student, expiresAt: expiry(), expiresIn: 3600 });
    });
    await context.route("**/api/auth/logout", (route) => {
      const token = (route.request().headers().authorization || "").replace(/^Bearer /, "");
      calls.push(["logout", accountOf(token) || "?"]);
      const account = accountOf(token);
      if (account) live.delete(account);
      return route.fulfill({ status: 204, body: "" });
    });
  }

  return { live, calls, install };
}

async function fillStudent(page, index, account, password) {
  await page.locator(`[name="username-${index}"]`).fill(account);
  await page.locator(`[name="password-${index}"]`).fill(password);
  await page.locator(`[name="day-${index}"]`).fill("3");
}

/** 一台電腦：開新的瀏覽器 context，單人登入 account，停在選遊戲頁。 */
async function loggedInElsewhere(browser, backend, account) {
  const context = await browser.newContext();
  await backend.install(context);
  const page = await context.newPage();
  await page.goto("Home/index.html");
  await page.locator('[data-role="student"]').click();
  await page.locator('[data-mode="single"]').click();
  await fillStudent(page, 0, account, STUDENTS[account].password);
  await page.locator('#login-form [type="submit"]').click();
  await page.waitForURL(/\/Select\/index\.html/);
  return { context, page, token: backend.live.get(account) };
}

async function openDualForm(browser, backend) {
  const context = await browser.newContext();
  await backend.install(context);
  const page = await context.newPage();
  await page.goto("Home/index.html");
  await page.locator('[data-role="student"]').click();
  await page.locator('[data-mode="dual"]').click();
  return { context, page };
}

/** 重新載入選遊戲頁：登入還有效就留在這頁，被接手作廢的話會被帶回登入頁。 */
async function expectStillLoggedIn(page) {
  await page.reload();
  await expect(page.locator("html")).not.toHaveAttribute("style", /visibility: hidden/);
  await expect(page).toHaveURL(/\/Select\/index\.html/);
}

for (const wrongPlayer of [2, 1]) {
  test(`雙人登入學生 ${wrongPlayer} 密碼錯：兩位在別台電腦的登入都還有效`, async ({ browser }) => {
    const backend = fakeBackend();
    const first = await loggedInElsewhere(browser, backend, "S001");
    const second = await loggedInElsewhere(browser, backend, "S002");
    backend.calls.length = 0;

    const { context, page } = await openDualForm(browser, backend);
    await fillStudent(page, 0, "S001", wrongPlayer === 1 ? "wrong" : STUDENTS.S001.password);
    await fillStudent(page, 1, "S002", wrongPlayer === 2 ? "wrong" : STUDENTS.S002.password);
    await page.locator('#login-form [type="submit"]').click();

    await expect(page.locator("#error-msg")).toHaveText(`學生 ${wrongPlayer} 帳號或密碼錯誤`);
    await expect(page).toHaveURL(/\/Home\/index\.html/);
    // 只送一次雙人登入，沒有一位一位登入，也沒有登出任何人。
    expect(backend.calls).toEqual([["pair-login", "S001", "S002"]]);
    expect(backend.live.get("S001")).toBe(first.token);
    expect(backend.live.get("S002")).toBe(second.token);
    await expectStillLoggedIn(first.page);
    await expectStillLoggedIn(second.page);

    await Promise.all([first.context.close(), second.context.close(), context.close()]);
  });
}

test("雙人登入兩位都對：一次接手兩位，存下兩位的 token，進入選遊戲頁", async ({ browser }) => {
  const backend = fakeBackend();
  const { context, page } = await openDualForm(browser, backend);
  await fillStudent(page, 0, "S001", STUDENTS.S001.password);
  await fillStudent(page, 1, "S002", STUDENTS.S002.password);

  await page.locator('#login-form [type="submit"]').click();
  await page.waitForURL(/\/Select\/index\.html/);

  expect(backend.calls).toEqual([["pair-login", "S001", "S002"]]);
  const stored = await page.evaluate(() => ({
    mode: sessionStorage.getItem("game_mode"),
    token: sessionStorage.getItem("token"),
    first: sessionStorage.getItem("student1_token"),
    second: sessionStorage.getItem("student2_token"),
    secondKey: sessionStorage.getItem("student2_key"),
  }));
  expect(stored).toEqual({
    mode: "double",
    token: backend.live.get("S001"),
    first: backend.live.get("S001"),
    second: backend.live.get("S002"),
    secondKey: "G8_S88",
  });
  await context.close();
});

test("雙人登入被暫停（429）時，訊息前面標出是哪一位", async ({ browser }) => {
  const backend = fakeBackend();
  const { context, page } = await openDualForm(browser, backend);
  await context.route("**/api/auth/student/pair-login", (route) => route.fulfill({
    status: 429, contentType: "application/json", headers: { "Retry-After": "900" },
    body: JSON.stringify({ detail: "密碼錯誤次數太多，請找老師解除鎖定，或 15 分鐘後再試", player: 2 }),
  }));
  await fillStudent(page, 0, "S001", STUDENTS.S001.password);
  await fillStudent(page, 1, "S002", STUDENTS.S002.password);

  await page.locator('#login-form [type="submit"]').click();

  await expect(page.locator("#error-msg")).toHaveText("學生 2：密碼錯誤次數太多，請找老師解除鎖定，或 15 分鐘後再試");
  await context.close();
});
