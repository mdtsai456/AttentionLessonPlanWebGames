// Home 登入：「登入中…」期間切換身份／模式，不可改變這次登入要存的模式。
/* global selectMode, selectRole -- Home/app.js 的頂層函式，在 page.evaluate 裡讀 */
import { test, expect } from "@playwright/test";

/** 攔截學生登入，回應要等 release() 才送出，用來卡在「登入中…」。 */
async function holdStudentLogin(page) {
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  const requests = [];
  await page.route("**/api/auth/student/login", async (route) => {
    requests.push(route.request().postDataJSON());
    await released;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        token: "student-token." + crypto.randomUUID(),
        studentKey: "G9_S99", grade: "G9", caseId: "S99", school: "TEST",
        expiresAt: new Date(Date.now() + 3600000).toISOString(), expiresIn: 3600,
      }),
    });
  });
  return { release, requests };
}

async function openSingleStudentForm(page) {
  await page.goto("Home/index.html");
  await page.locator('[data-role="student"]').click();
  await page.locator('[data-mode="single"]').click();
  await page.locator('[name="username-0"]').fill("S0001");
  await page.locator('[name="password-0"]').fill("pw");
  await page.locator('[name="day-0"]').fill("3");
}

test("切換模式或身分後，帳號密碼欄位會清空，不殘留前一位使用者輸入的內容", async ({ page }) => {
  await openSingleStudentForm(page);
  await expect(page.locator('[name="username-0"]')).toHaveValue("S0001");

  await page.locator('[data-mode="double"]').click();
  await expect(page.locator('[name="username-0"]')).toHaveValue("");
  await expect(page.locator('[name="username-1"]')).toHaveValue("");
  await expect(page.locator('[name="password-0"]')).toHaveValue("");

  await page.locator('[name="username-0"]').fill("S0002");
  await page.locator('[data-role="teacher"]').click();
  await expect(page.locator('[name="username-0"]')).toHaveValue("");
});

test("帳號密碼欄位帶有防止瀏覽器自動帶入前次帳號的 autocomplete 設定", async ({ page }) => {
  await openSingleStudentForm(page);
  await expect(page.locator('[name="username-0"]')).toHaveAttribute("autocomplete", "off");
  await expect(page.locator('[name="password-0"]')).toHaveAttribute("autocomplete", "new-password");
});

test("密碼錯太多次被暫停登入（429）時，顯示後端給的等待訊息", async ({ page }) => {
  await page.route("**/api/auth/student/login", (route) => route.fulfill({
    status: 429, contentType: "application/json", headers: { "Retry-After": "900" },
    body: JSON.stringify({ detail: "密碼錯誤次數太多，請 15 分鐘後再試" }),
  }));
  await openSingleStudentForm(page);

  await page.locator('#login-form [type="submit"]').click();

  await expect(page.locator("#error-msg")).toHaveText("密碼錯誤次數太多，請 15 分鐘後再試");
});

test("登入一直沒有回應：15 秒後顯示連不上，可以再按一次", async ({ page }) => {
  await page.clock.install();
  const login = await holdStudentLogin(page);
  await openSingleStudentForm(page);
  const submit = page.locator('#login-form [type="submit"]');
  await submit.click();
  await expect.poll(() => login.requests.length).toBe(1);

  await page.clock.runFor(14_000);
  await expect(page.locator("#error-msg")).toHaveText("登入中…");
  await page.clock.runFor(1_000);
  await expect(page.locator("#error-msg")).toHaveText("後端連不上，請稍後再試");
  await expect(submit).toBeEnabled();
});

test("雙人登入：每位學生的欄位各是一組，報讀聽得出是哪一位", async ({ page }) => {
  await page.goto("Home/index.html");
  await page.locator('[data-role="student"]').click();
  await page.locator('[data-mode="double"]').click();
  for (const [index, name] of ["學生 1", "學生 2"].entries()) {
    await expect(page.getByRole("group", { name }).getByLabel("帳號")).toHaveAttribute("name", `username-${index}`);
    await expect(page.getByRole("group", { name }).getByLabel("密碼")).toHaveAttribute("name", `password-${index}`);
  }
});

test("帳號與密碼的名稱一直看得到，填了字也不消失", async ({ page }) => {
  await openSingleStudentForm(page);
  for (const name of ["帳號", "密碼", "第幾天"]) {
    await expect(page.locator(".field-label", { hasText: name })).toBeVisible();
  }
});

test("選好老師或模式後，游標直接在第一格帳號", async ({ page }) => {
  await page.goto("Home/index.html");
  await page.locator('[data-role="teacher"]').click();
  await expect(page.locator('[name="username-0"]')).toBeFocused();
  await page.locator('[data-role="student"]').click();
  await page.locator('[data-mode="double"]').click();
  await expect(page.locator('[name="username-0"]')).toBeFocused();
});

test("密碼照打的送出，前後的空白不去掉；帳號前後的空白去掉", async ({ page }) => {
  const login = await holdStudentLogin(page);
  await openSingleStudentForm(page);
  await page.locator('[name="username-0"]').fill(" S0001 ");
  await page.locator('[name="password-0"]').fill(" p w ");
  await page.locator('#login-form [type="submit"]').click();
  await expect.poll(() => login.requests).toEqual([{ account: "S0001", password: " p w " }]);
  login.release();
});

// 登入成功後才登出舊 token：先登出的話，密碼打錯時另一個分頁正在玩的遊戲會被作廢（見 Home/app.js）。
test("新登入成功後，才登出這台瀏覽器已存的舊 token", async ({ page }) => {
  const calls = [];
  await page.route("**/api/auth/logout", (route) => {
    calls.push("logout");
    return route.fulfill({ status: 204, body: "" });
  });
  await page.route("**/api/auth/student/login", (route) => {
    calls.push("login");
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({
        token: "student-token." + crypto.randomUUID(),
        studentKey: "G9_S99", grade: "G9", caseId: "S99", school: "TEST",
        expiresAt: new Date(Date.now() + 3600000).toISOString(), expiresIn: 3600,
      }),
    });
  });
  await openSingleStudentForm(page);
  await page.evaluate(() => sessionStorage.setItem("webgame_identity", JSON.stringify({
    role: "student", mode: "single", logins: [{ token: "stale-token", account: "S0001", currentDay: 1 }],
  })));

  await page.locator('#login-form [type="submit"]').click();
  await page.waitForURL(/\/Select\/index\.html/);

  await expect.poll(() => calls).toEqual(["login", "logout"]);
});

for (const [label, change] of [
  ["改選雙人", () => selectMode("double")],
  ["改選老師", () => selectRole("teacher")],
]) {
  test(`單人登入中${label}，仍以單人登入並進入 Select`, async ({ page }) => {
    const login = await holdStudentLogin(page);
    await openSingleStudentForm(page);
    await page.locator('#login-form [type="submit"]').click();
    await expect(page.locator("#error-msg")).toHaveText("登入中…");
    expect(login.requests).toHaveLength(1);

    // 直接呼叫頁面函式，模擬登入回應前使用者又按了別的按鈕。
    await page.evaluate(change);
    login.release();

    await page.waitForURL(/\/Select\/index\.html/);
    const { role, mode } = await page.evaluate(() => JSON.parse(sessionStorage.getItem("webgame_identity")));
    expect({ role, mode }).toEqual({ role: "student", mode: "single" });
    // 守門驗證通過後頁面可見，沒有被踢回 Home。
    await expect(page.locator("html")).not.toHaveAttribute("style", /visibility: hidden/);
    await expect(page).toHaveURL(/\/Select\/index\.html/);
  });
}

test("登入中身份與模式按鈕停用，失敗後恢復", async ({ page }) => {
  await page.route("**/api/auth/student/login", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.fulfill({ status: 401, contentType: "application/json", body: '{"detail":"帳號或密碼錯誤"}' });
  });
  await openSingleStudentForm(page);
  await page.locator('#login-form [type="submit"]').click();

  await expect(page.locator("#error-msg")).toHaveText("登入中…");
  for (const selector of ['[data-role="student"]', '[data-role="teacher"]', '[data-mode="single"]', '[data-mode="double"]']) {
    await expect(page.locator(selector)).toBeDisabled();
  }

  await expect(page.locator("#error-msg")).toHaveText("帳號或密碼錯誤");
  for (const selector of ['[data-role="student"]', '[data-role="teacher"]', '[data-mode="single"]', '[data-mode="double"]']) {
    await expect(page.locator(selector)).toBeEnabled();
  }
});

test("裝置時鐘快 2 小時：登入後仍留在 Select，到期時間以 expiresIn 計算", async ({ page }) => {
  const token = "student-token." + crypto.randomUUID();
  const serverExpiry = () => new Date(Date.now() + 3600000).toISOString();
  const student = { studentKey: "G9_S99", grade: "G9", caseId: "S99", school: "TEST" };
  await page.route("**/api/auth/student/login", (route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ token, ...student, expiresAt: serverExpiry(), expiresIn: 3600 }),
  }));
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 200, contentType: "application/json", headers: { "Cache-Control": "no-store" },
    body: JSON.stringify({ role: "student", ...student, expiresAt: serverExpiry(), expiresIn: 3599 }),
  }));
  await page.clock.install({ time: Date.now() + 2 * 3600000 });
  await page.clock.resume();
  await openSingleStudentForm(page);
  await page.locator('#login-form [type="submit"]').click();

  await page.waitForURL(/\/Select\/index\.html/);
  await expect(page.locator("html")).not.toHaveAttribute("style", /visibility: hidden/);
  const remaining = await page.evaluate(() => window.WebGameAuth.expiresAt - Date.now());
  expect(remaining).toBeGreaterThan(3500000);
  await expect(page).toHaveURL(/\/Select\/index\.html/);
});
