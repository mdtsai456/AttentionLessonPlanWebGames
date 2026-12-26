// 老師後台的場域總覽：還沒選學生時顯示整個場域的趨勢、學生小卡與五款遊戲的前後比較。
import { test, expect } from "@playwright/test";
import { TEACHER, loginAs } from "../support/helpers.mjs";

const TEACHER_PAGE = "Teacher_platform/index.html";

const STUDENTS = [
  { studentKey: "G9_A01", grade: "G9", caseId: "A01", school: "TEST", sessionCount: 2 },
  { studentKey: "G9_B02", grade: "G9", caseId: "B02", school: "TEST", sessionCount: 2 },
  { studentKey: "G9_C03", grade: "G9", caseId: "C03", school: "TEST", sessionCount: 0 },
];

const play = (gameType, day, accuracy, extra = {}) => ({
  gameType, mode: "single", currentDay: day, startTime: `2026-09-28 04:${String(day).padStart(2, "0")}:00`,
  stats: { stage: 6, accuracy, levelAccuracy: [1, 1, 1, 1, 1, 1], avgReactionMs: 1500, ...extra },
});

// 甲：賽道攔截 60% → 80%。乙：50% → 50%。丙還沒有成績。
// 場域第一個月 (60 + 50) ÷ 2 = 55%，第二個月 (80 + 50) ÷ 2 = 65%，進步 10 個百分點。
const RECORDS = {
  G9_A01: [play("DCCS", 1, 0.6, { avgReactionMs: 2000 }), play("DCCS", 13, 0.8, { avgReactionMs: 1600 })],
  G9_B02: [play("DCCS", 1, 0.5, { avgReactionMs: 2000 }), play("DCCS", 13, 0.5, { avgReactionMs: 1600 })],
  G9_C03: [],
};

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

/** beforeRecords 回 "abort" 讓全場域成績的請求斷線，或在 await 期間卡住模擬慢回應；missing 是回應裡沒有的學生。 */
async function openTeacher(page, { students = STUDENTS, records = RECORDS, beforeRecords = null, missing = [] } = {}) {
  const requests = [];
  page.on("request", (request) => {
    if (/\/records$|\/report\?/.test(request.url())) requests.push(new URL(request.url()).pathname);
  });
  await page.route("**/api/me/students", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ students }) })
  );
  await page.route("**/api/me/students/records", async (route) => {
    if (beforeRecords && await beforeRecords() === "abort") return route.abort("failed");
    const body = { school: "TEST", students: students.filter(({ studentKey }) => !missing.includes(studentKey))
      .map(({ studentKey }) => ({ studentKey, records: records[studentKey] || [] })) };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.route("**/api/students/*/report*", async (route) => {
    const key = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]);
    return route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({ records: records[key] || [] }),
    });
  });
  await loginAs(page, TEACHER);
  await page.goto(TEACHER_PAGE);
  return requests;
}

const overview = (page) => page.locator("#school-overview");
const studentCard = (page, key) => page.locator(`.ov-student[data-student="${key}"]`);
const gameRow = (page, name) => page.locator(".ov-game", { hasText: name });

test("登入後還沒選學生，直接看到場域總覽與前後比較", async ({ page }) => {
  await openTeacher(page);

  await expect(overview(page)).toBeVisible();
  await expect(page.locator("#empty-hint")).toBeHidden();
  await expect(page.locator("#student-select option").first()).toHaveText("全部學生（場域總覽）");
  await expect(page.locator("#overview-sub")).toContainText("TEST · 3 位學生 · 僅計單人模式");

  const headline = page.locator("#overview-headline");
  await expect(headline).toContainText("第一個月 55.0%");
  await expect(headline).toContainText("第二個月 65.0%");
  await expect(headline).toContainText("▲ 進步 10.0 個百分點");
  await expect(page.locator("#overview-trend-note")).toContainText("只算兩個月都有成績的 2 位學生");
});

test("趨勢圖在休息的那個月斷開，每一點都說明是幾位學生的平均", async ({ page }) => {
  await openTeacher(page);

  const trend = page.locator("#overview-trend");
  await expect(trend.locator("svg")).toContainText("休息一個月");
  // 第 1 週與第 5 週各一點，中間不連線。
  await expect(trend.locator("polyline")).toHaveCount(2);
  await expect(trend.locator(".ov-point")).toHaveCount(2);
  await expect(trend.locator(".ov-point").first()).toHaveAttribute("aria-label", "第 1 週　55.0%　2 位學生有成績");

  await trend.locator(".ov-point").nth(1).focus();
  await expect(trend.locator(".ov-tip")).toHaveText("第 5 週　65.0%　2 位學生有成績");

  await page.locator(".ov-details summary").click();
  const rows = page.locator("#overview-trend-table tbody tr");
  await expect(rows).toHaveCount(8);
  await expect(rows.nth(0)).toContainText("55.0%");
  await expect(rows.nth(1)).toContainText("—");
  await expect(rows.nth(4)).toContainText("第 5 週（休息一個月後）");
});

test("學生小卡顯示完成次數與進步幅度，沒成績的學生也在名單上", async ({ page }) => {
  const days = [1, 2, 13].flatMap((day) => ["DCCS", "DAT", "EFT", "TGame", "IM"].map((game) => play(game, day, day === 13 ? 0.8 : 0.6)));
  // 第 3 次只玩了一款。
  const records = { ...RECORDS, G9_A01: [...days, play("DCCS", 3, 0.6)] };
  await openTeacher(page, { records });

  const first = studentCard(page, "G9_A01");
  await expect(first).toContainText("已完成 3／24 次，另有 1 次沒做完");
  await expect(first).toContainText("第二個月正確率 80%");
  await expect(first).toContainText("▲ 進步 20.0 個百分點");
  await expect(studentCard(page, "G9_B02")).toContainText("─ 持平");
  await expect(studentCard(page, "G9_C03")).toContainText("尚無成績");
});

test("學生一覽可以把退步最多的排前面，還不能比較的排最後", async ({ page }) => {
  const students = ["A01", "B02", "C03", "D04"].map((caseId) => (
    { studentKey: `G9_${caseId}`, grade: "G9", caseId, school: "TEST", sessionCount: 2 }));
  await openTeacher(page, { students, records: { ...RECORDS, G9_D04: [play("DCCS", 1, 0.9), play("DCCS", 13, 0.6)] } });
  const order = () => page.locator(".ov-student").evaluateAll((cards) => cards.map((card) => card.dataset.student.slice(3)));

  await expect.poll(order).toEqual(["A01", "B02", "C03", "D04"]);
  await page.selectOption("#overview-sort", "decline");
  expect(await order()).toEqual(["D04", "B02", "A01", "C03"]);
  await page.selectOption("#overview-sort", "list");
  expect(await order()).toEqual(["A01", "B02", "C03", "D04"]);
});

test("點學生小卡等於選了這位學生；選回第一項回到總覽", async ({ page }) => {
  await openTeacher(page);

  await studentCard(page, "G9_A01").click();
  await expect(page.locator("#student-select")).toHaveValue("G9_A01");
  await expect(page.locator("#view-student-key")).toHaveText("受試個案：G9_A01");
  await expect(overview(page)).toBeHidden();
  await expect(page.locator('#day-row [data-day="1"]')).toHaveClass(/has-data/);

  await page.selectOption("#student-select", "");
  await expect(overview(page)).toBeVisible();
  await expect(page.locator("#report-view")).toBeHidden();
});

test("反應時間要先選一款遊戲；指令出擊改稱平均任務用時", async ({ page }) => {
  await openTeacher(page);
  const reaction = page.locator('#overview-metric [data-metric="reactionMs"]');
  await expect(reaction).toBeDisabled();

  await page.selectOption("#overview-game", "DCCS");
  await expect(reaction).toBeEnabled();
  await reaction.click();
  const headline = page.locator("#overview-headline");
  await expect(headline).toContainText("賽道攔截 · 平均反應時間");
  await expect(headline).toContainText("第一個月 2.00 秒");
  await expect(headline).toContainText("第二個月 1.60 秒");
  await expect(headline).toContainText("▼ 變快 20.0%");

  await page.selectOption("#overview-game", "IM");
  await expect(reaction).toHaveText("平均任務用時");

  // 切回全部遊戲時，反應時間不適用，回到正確率。
  await page.selectOption("#overview-game", "all");
  await expect(reaction).toBeDisabled();
  await expect(page.locator('#overview-metric [data-metric="accuracy"]')).toHaveAttribute("aria-pressed", "true");
  await expect(headline).toContainText("全部遊戲 · 正確率");
});

test("五款遊戲各自比較，沒有成績的那款不畫成 0", async ({ page }) => {
  await openTeacher(page);

  await expect(gameRow(page, "賽道攔截")).toContainText("55% → 65%");
  await expect(gameRow(page, "賽道攔截")).toContainText("▲ 進步 10.0 個百分點");
  await expect(gameRow(page, "漂浮泡泡")).toContainText("尚無法比較");
  await expect(gameRow(page, "漂浮泡泡").locator(".ov-dot")).toHaveCount(0);
});

test("全場域的成績只送一個請求；回來前顯示載入中", async ({ page }) => {
  const gate = deferred();
  const requests = await openTeacher(page, { beforeRecords: () => gate.promise });

  await expect(page.locator("#overview-status")).toContainText("成績載入中…");
  await expect(page.locator("#overview-refresh")).toBeDisabled();
  await expect(page.locator("#overview-body")).toBeHidden();

  gate.resolve();
  await expect(page.locator("#overview-status")).toBeHidden();
  await expect(page.locator("#overview-headline")).toContainText("第一個月 55.0%");
  await expect(page.locator("#overview-refresh")).toBeEnabled();
  expect(requests).toEqual(["/api/me/students/records"]);
});

test("載入期間先點進學生：那邊讀到的比較新，不會被總覽較舊的回應蓋掉", async ({ page }) => {
  const gate = deferred();
  const stale = structuredClone(RECORDS);
  const records = { ...RECORDS, G9_B02: [...RECORDS.G9_B02, play("DCCS", 14, 0.9)] };
  await openTeacher(page, { records });
  await expect(page.locator("#overview-headline")).toContainText("第二個月 75.0%");
  await page.route("**/api/me/students/records", async (route) => {
    await gate.promise;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      school: "TEST", students: Object.entries(stale).map(([studentKey, list]) => ({ studentKey, records: list })),
    }) });
  });
  await page.locator("#overview-refresh").click();
  await page.selectOption("#student-select", "G9_B02");
  await expect(page.locator('#day-row [data-day="14"]')).toHaveClass(/has-data/);
  gate.resolve();
  await page.selectOption("#student-select", "");
  await expect(page.locator("#overview-status")).toBeHidden();
  await expect(page.locator("#overview-headline")).toContainText("第二個月 75.0%");
});

test("回應裡缺了某位學生時說明缺了誰，不當成 0 分", async ({ page }) => {
  await openTeacher(page, { missing: ["G9_A01"] });

  await expect(page.locator("#overview-status")).toContainText("3 位學生中有 1 位的成績讀取失敗，以下數字不含這 1 位：G9_A01");
  await expect(studentCard(page, "G9_A01")).toContainText("成績讀取失敗");
  await expect(page.locator("#overview-headline")).toContainText("第一個月 50.0%");
});

test("讀取失敗時只顯示錯誤與重試，不畫空的圖；重試後補上", async ({ page }) => {
  let fail = true;
  await openTeacher(page, { beforeRecords: () => (fail ? "abort" : null) });

  const status = page.locator("#overview-status");
  await expect(status).toContainText("成績讀取失敗，請檢查網路後重試。");
  await expect(page.locator("#overview-body")).toBeHidden();

  fail = false;
  await status.getByRole("button", { name: "重試" }).click();
  await expect(status).toBeHidden();
  await expect(page.locator("#overview-headline")).toContainText("第一個月 55.0%");
});

test("場域還沒有任何成績時說明原因", async ({ page }) => {
  await openTeacher(page, { records: {} });

  await expect(page.locator("#overview-trend")).toContainText("這個場域還沒有任何成績。");
  await expect(page.locator(".ov-student")).toHaveCount(3);
});

test("名冊沒有學生時不顯示總覽", async ({ page }) => {
  await openTeacher(page, { students: [] });

  await expect(page.locator("#empty-hint")).toBeVisible();
  await expect(overview(page)).toBeHidden();
  await expect(page.locator("#student-select option")).toHaveText(["請選擇學生"]);
});

test("重新整理會重新抓全場域的成績", async ({ page }) => {
  const records = { ...RECORDS };
  await openTeacher(page, { records });
  await expect(page.locator("#overview-headline")).toContainText("第二個月 65.0%");

  // 乙在第二個月多了一筆 90%：他的第二個月變 (50 + 90) ÷ 2 = 70%，場域 (80 + 70) ÷ 2 = 75%。
  records.G9_B02 = [...RECORDS.G9_B02, play("DCCS", 14, 0.9)];
  await page.locator("#overview-refresh").click();
  await expect(page.locator("#overview-headline")).toContainText("第二個月 75.0%");
});

test("點進學生時讀到的最新成績，回到總覽後也看得到", async ({ page }) => {
  const records = { ...RECORDS };
  await openTeacher(page, { records });
  await expect(page.locator("#overview-headline")).toContainText("第二個月 65.0%");

  records.G9_B02 = [...RECORDS.G9_B02, play("DCCS", 14, 0.9)];
  await page.selectOption("#student-select", "G9_B02");
  await expect(page.locator('#day-row [data-day="14"]')).toHaveClass(/has-data/);
  await page.selectOption("#student-select", "");
  await expect(page.locator("#overview-headline")).toContainText("第二個月 75.0%");
});

test("剛好進步 2.0 個百分點算進步，不因為浮點誤差變成持平", async ({ page }) => {
  // 0.58 − 0.56 在浮點數裡是 0.01999…
  await openTeacher(page, { records: { ...RECORDS, G9_A01: [play("DCCS", 1, 0.56), play("DCCS", 13, 0.58)] } });
  await expect(studentCard(page, "G9_A01")).toContainText("▲ 進步 2.0 個百分點");
});

test("點學生小卡後焦點移到學生標題", async ({ page }) => {
  await openTeacher(page);
  await studentCard(page, "G9_A01").click();
  await expect(page.locator("#view-student-key")).toBeFocused();
});

test("名單還沒回來就先讀全場域的成績，兩個一起等", async ({ page }) => {
  const roster = deferred();
  await page.route("**/api/me/students", async (route) => {
    await roster.promise;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ students: STUDENTS }) });
  });
  const requests = [];
  await page.route("**/api/me/students/records", (route) => {
    requests.push("records");
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ school: "TEST", students: STUDENTS.map(({ studentKey }) => ({ studentKey, records: RECORDS[studentKey] })) }),
    });
  });
  await loginAs(page, TEACHER);
  await page.goto(TEACHER_PAGE);

  await expect.poll(() => requests).toEqual(["records"]);
  await expect(overview(page)).toBeHidden();
  roster.resolve();
  await expect(page.locator("#overview-headline")).toContainText("第一個月 55.0%");
  expect(requests).toEqual(["records"]);
});

test("切換趨勢圖的遊戲或指標只重畫趨勢圖，學生小卡與五款遊戲不動", async ({ page }) => {
  await openTeacher(page);
  await expect(studentCard(page, "G9_A01")).toContainText("第二個月正確率");
  await page.evaluate(() => {
    document.querySelector(".ov-student").marked = true;
    document.querySelector(".ov-game").marked = true;
  });

  await page.selectOption("#overview-game", "DCCS");
  await page.locator('#overview-metric [data-metric="reactionMs"]').click();
  await expect(page.locator("#overview-headline")).toContainText("賽道攔截 · 平均反應時間");
  expect(await page.evaluate(() =>
    [".ov-student", ".ov-game"].map((selector) => document.querySelector(selector).marked))).toEqual([true, true]);
});

test("頁面有一個大標題（h1），報讀軟體可以直接跳過去", async ({ page }) => {
  await openTeacher(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("學生進度");
});

test("滑鼠移到學生小卡上時，「退步」的字和底色對比至少 4.5", async ({ page }) => {
  await openTeacher(page, { records: { ...RECORDS, G9_A01: [play("DCCS", 1, 0.8), play("DCCS", 13, 0.6)] } });
  const card = studentCard(page, "G9_A01");
  await expect(card.locator(".is-down")).toBeVisible();
  await card.hover();
  // 底色有 0.15 秒的漸變，等它停在滑過的顏色再量。
  await expect(card).toHaveCSS("background-color", "rgb(230, 239, 232)");
  const ratio = await card.evaluate((element) => {
    const luminance = (color) => {
      const [r, g, b] = color.match(/[\d.]+/g).slice(0, 3).map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const text = luminance(getComputedStyle(element.querySelector(".is-down")).color);
    const back = luminance(getComputedStyle(element).backgroundColor);
    return (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
});

test("成績比名單先失敗：不留下未處理的錯誤，名單回來後顯示讀取失敗與重試", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const roster = deferred();
  await page.route("**/api/me/students", async (route) => {
    await roster.promise;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ students: STUDENTS }) });
  });
  await page.route("**/api/me/students/records", (route) => route.abort("failed"));
  await loginAs(page, TEACHER);
  const failed = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/me/students/records"));
  await page.goto(TEACHER_PAGE);
  await failed;
  await page.waitForTimeout(200); // 未處理的錯誤要等一輪事件才會報出來
  roster.resolve();

  await expect(page.locator("#overview-status")).toContainText("成績讀取失敗，請檢查網路後重試。");
  expect(errors).toEqual([]);
});
