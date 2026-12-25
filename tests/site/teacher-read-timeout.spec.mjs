// #279：老師後台的讀取卡住時（連線沒斷、也一直不回），15 秒後當成讀取失敗，走各自的錯誤與重試；
// 學生名單還沒回來時，選單與提示卡寫「學生名單載入中…」，不要看起來像沒有學生。
import { test, expect } from "@playwright/test";
import { TEACHER, loginAs, routeStudents } from "../support/helpers.mjs";

const TEACHER_PAGE = "Teacher_platform/index.html";
const READ_TIMEOUT_MS = 15_000;

/** 這個網址的請求一直不回；stuck.release() 之後的請求交給其他攔截或假後端。 */
async function stall(page, url) {
  const stuck = { requests: 0, release: null };
  const handler = () => {
    stuck.requests += 1; // 不 fulfill 也不 abort：請求就這樣掛著。
  };
  await page.route(url, handler);
  stuck.release = () => page.unroute(url, handler);
  return stuck;
}

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function openTeacher(page) {
  await page.clock.install();
  await loginAs(page, TEACHER);
  await page.goto(TEACHER_PAGE);
}

test("學生名單還沒回來：選單與提示卡寫「學生名單載入中…」，搜尋框先停用；卡住 15 秒後顯示讀取失敗", async ({ page }) => {
  const stuck = await stall(page, "**/api/me/students");
  await openTeacher(page);
  await expect.poll(() => stuck.requests).toBe(1);

  await expect(page.locator("#student-select option")).toHaveText(["學生名單載入中…"]);
  await expect(page.locator("#empty-hint h3")).toHaveText("學生名單載入中…");
  await expect(page.locator("#student-search")).toBeDisabled();

  await page.clock.runFor(READ_TIMEOUT_MS - 1000);
  await expect(page.locator("#empty-hint h3")).toHaveText("學生名單載入中…");
  await page.clock.runFor(1000);
  await expect(page.locator("#student-select option")).toHaveText(["學生名單讀取失敗"]);
  await expect(page.locator("#empty-hint h3")).toHaveText("學生名單讀取失敗");
  await expect(page.locator("#student-search")).toBeDisabled();
});

test("學生名單回來後：場域沒有學生時提示卡換回「請於上方選取學生」，搜尋框可用", async ({ page }) => {
  await routeStudents(page, []);
  await openTeacher(page);
  await expect(page.locator("#student-select option")).toHaveText(["請選擇學生"]);
  await expect(page.locator("#empty-hint h3")).toHaveText("請於上方選取學生");
  await expect(page.locator("#student-search")).toBeEnabled();
});

test("學生名單回來後：有學生就顯示場域總覽，搜尋框可用", async ({ page }) => {
  await routeStudents(page, [["G9", "A01", 1]]);
  await openTeacher(page);
  await expect(page.locator("#school-overview")).toBeVisible();
  await expect(page.locator("#student-select option").first()).toHaveText("全部學生（場域總覽）");
  await expect(page.locator("#student-search")).toBeEnabled();
});

test("全場域成績卡住 15 秒：總覽顯示讀取失敗與重試，「重新整理」可以再按；重試讀到就補上", async ({ page }) => {
  await routeStudents(page, [["G9", "A01", 1]]);
  const stuck = await stall(page, "**/api/me/students/records");
  await openTeacher(page);
  const status = page.locator("#overview-status");
  await expect(status).toContainText("成績載入中…");
  await expect(page.locator("#overview-refresh")).toBeDisabled();

  await page.clock.runFor(READ_TIMEOUT_MS);
  await expect(status).toContainText("成績讀取失敗，請檢查網路後重試。");
  await expect(page.locator("#overview-refresh")).toBeEnabled();

  await stuck.release();
  await page.route("**/api/me/students/records", (route) =>
    route.fulfill(json({ school: "TEST", students: [{ studentKey: "G9_A01", records: [] }] })));
  await status.getByRole("button", { name: "重試" }).click();
  await expect(status).not.toContainText("讀取失敗");
  await expect(page.locator('.ov-student[data-student="G9_A01"]')).toBeVisible();
});

test("單一學生的成績卡住 15 秒：顯示讀取失敗與「重試」", async ({ page }) => {
  await routeStudents(page, [["G9", "A01", 1]]);
  const stuck = await stall(page, "**/api/students/*/report*");
  await openTeacher(page);
  await page.locator("#student-select").selectOption("G9_A01");
  await expect(page.locator("#day-prompt")).toContainText("成績載入中…");
  await expect.poll(() => stuck.requests).toBe(1);

  await page.clock.runFor(READ_TIMEOUT_MS);
  await expect(page.locator("#day-prompt")).toContainText("讀取失敗");
  await expect(page.locator("#report-retry")).toBeVisible();
});

test("被退回的成績卡住 15 秒：說明讀取失敗，「重新整理」可以再按", async ({ page }) => {
  await routeStudents(page, [["G9", "A01", 1]]);
  const stuck = await stall(page, "**/api/me/rejected-scores");
  await openTeacher(page);
  await expect.poll(() => stuck.requests).toBe(1);
  await expect(page.locator("#rejected-scores")).toBeHidden();

  await page.clock.runFor(READ_TIMEOUT_MS);
  await expect(page.locator("#rejected-sub")).toHaveText("被退回的成績讀取失敗，請按「重新整理」再試。");
  await expect(page.locator("#rejected-refresh")).toBeEnabled();
});
