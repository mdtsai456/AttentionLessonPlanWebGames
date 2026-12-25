// #279：老師後台在平板直放（768 寬）也要好用：趨勢圖的字不縮小、資料點點得到，
// 「被退回的成績」不必左右捲就按得到「已處理」，整頁不會左右捲。電腦上的版面不變。
import { test, expect } from "@playwright/test";
import { TEACHER, loginAs } from "../support/helpers.mjs";

const TEACHER_PAGE = "Teacher_platform/index.html";
const TABLET = { width: 768, height: 1024 };
const DESKTOP = { width: 1280, height: 800 };

const STUDENTS = ["A01", "B02", "C03"].map((caseId) => (
  { studentKey: `G9_${caseId}`, grade: "G9", caseId, school: "TEST", sessionCount: 24 }
));
const DAYS = Array.from({ length: 24 }, (_, index) => index + 1);
const play = (day) => ({
  gameType: "DCCS", mode: "single", currentDay: day, startTime: `2026-09-28 04:${String(day).padStart(2, "0")}:00`,
  stats: { stage: 6, accuracy: 0.5 + day / 60, levelAccuracy: [1, 1, 1, 1, 1, 1], avgReactionMs: 1500 },
});
// 原因取後端最長的那一類訊息，遊戲取最長的寫法（雙人、有關卡）。
const REJECTED = {
  id: 5, studentKey: "G1_S001", gameType: "TGame", mode: "double", currentDay: 3, stage: 3,
  playedAt: "2026-12-18T04:00:00Z", status: 400, reason: "這一天的場次已滿（每天每款遊戲最多 2 場）",
  reportedAt: "2026-12-19T01:02:03Z",
};

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function openTeacher(page, viewport) {
  await page.setViewportSize(viewport);
  await page.route("**/api/me/students", (route) => route.fulfill(json({ students: STUDENTS })));
  await page.route("**/api/me/students/records", (route) => route.fulfill(json({
    school: "TEST", students: STUDENTS.map(({ studentKey }) => ({ studentKey, records: DAYS.map(play) })),
  })));
  await page.route("**/api/students/*/report*", (route) => route.fulfill(json({ records: DAYS.map(play) })));
  await page.route("**/api/me/rejected-scores", (route) => route.fulfill(json({
    school: "TEST", total: 2, rejected: [REJECTED, { ...REJECTED, id: 6, reason: null }],
  })));
  await loginAs(page, TEACHER);
  await page.goto(TEACHER_PAGE);
  await page.locator(".ov-point").first().waitFor();
}

/** 趨勢圖實際畫出來的樣子：字的大小（px）、資料點可以點的範圍、圖有沒有超出它的框。 */
function trend(page) {
  return page.locator("#overview-trend").evaluate((box) => {
    const svg = box.querySelector("svg");
    const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
    const hit = box.querySelector(".ov-point circle").getBoundingClientRect();
    return {
      viewBox: svg.getAttribute("viewBox"),
      axisFont: parseFloat(getComputedStyle(box.querySelector(".ov-axis")).fontSize) * scale,
      hit: Math.min(hit.width, hit.height),
      overflow: box.scrollWidth - box.clientWidth,
      height: svg.getBoundingClientRect().height,
    };
  });
}

const pageOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

test("平板直放：趨勢圖的字維持 12px、不必左右捲，資料點可以點的範圍至少 44px", async ({ page }) => {
  await openTeacher(page, TABLET);
  const shown = await trend(page);
  expect(shown.axisFont).toBeGreaterThanOrEqual(11.9);
  expect(shown.overflow).toBeLessThanOrEqual(0);
  expect(shown.hit).toBeGreaterThanOrEqual(43.5);
  // 字沒有互相蓋到：相鄰兩週的週次標籤不重疊，「休息一個月」留在灰底裡。
  const overlaps = await page.locator("#overview-trend").evaluate((box) => {
    const weeks = [...box.querySelectorAll("text.ov-axis")].filter((el) => /^第 \d 週$/.test(el.textContent))
      .map((el) => el.getBoundingClientRect());
    const found = weeks.length === 8 ? [] : [`週次標籤有 ${weeks.length} 個`];
    weeks.sort((a, b) => a.left - b.left).forEach((rect, index) => {
      if (index && rect.left < weeks[index - 1].right) found.push("週次標籤重疊");
    });
    const rest = box.querySelector("rect").getBoundingClientRect();
    const label = box.querySelector(".ov-rest").getBoundingClientRect();
    if (label.left < rest.left || label.right > rest.right) found.push("「休息一個月」超出灰底");
    return found;
  });
  expect(overlaps).toEqual([]);
});

test("平板直放：「被退回的成績」不必左右捲，「已處理」在畫面內；整頁不會左右捲", async ({ page }) => {
  await openTeacher(page, TABLET);
  const container = page.locator("#rejected-scores .table-container");
  expect(await container.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  for (const button of await page.locator("#rejected-tbody button").all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  // 只有原因可以隨意換行；遊戲只在名稱與括號之間換、回報時間只在日期與時間之間換，其餘都是一行。
  const row = await page.locator("#rejected-tbody tr").first().evaluate((tr) => {
    // 文字排成幾行：把每個字框的上緣收集起來數。
    const lineCount = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
    };
    const [student, game, day, , time, action] = tr.cells;
    return {
      parts: [...game.children, ...time.children].map((span) => [span.textContent, lineCount(span)]),
      others: [student, day, action.firstChild].map(lineCount), // 學生、第幾天、「已處理」按鈕上的字
      time: time.textContent,
    };
  });
  expect(row.parts).toEqual([["勇闖迷宮", 1], ["（雙人，第 3 關）", 1], ["2026-12-19", 1], ["09:02", 1]]);
  expect(row.others).toEqual([1, 1, 1]);
  expect(row.time).toBe("2026-12-19 09:02");
  expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
});

test("手機寬度：表格在自己的框裡左右捲，整頁不會跟著變寬；趨勢圖的字一樣是 12px", async ({ page }) => {
  await openTeacher(page, { width: 390, height: 844 });
  expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
  expect((await trend(page)).axisFont).toBeGreaterThanOrEqual(11.9);
});

test("電腦：趨勢圖照原本的比例放大，表格每一列都是一行", async ({ page }) => {
  await openTeacher(page, DESKTOP);
  const shown = await trend(page);
  expect(shown.viewBox).toBe("0 0 1000 300");
  expect(shown.axisFont).toBeGreaterThan(13);
  expect(shown.overflow).toBeLessThanOrEqual(0);
  const heights = await page.locator("#rejected-tbody tr").evaluateAll((rows) => rows.map((row) => row.offsetHeight));
  expect(new Set(heights).size).toBe(1);
  expect(heights[0]).toBeLessThan(70);
});

test("視窗變窄或平板轉向後，趨勢圖照新的寬度重畫；看學生逐日成績時轉向，回總覽也是對的", async ({ page }) => {
  await openTeacher(page, DESKTOP);
  await page.setViewportSize(TABLET);
  await expect.poll(async () => (await trend(page)).axisFont).toBeCloseTo(12, 0);
  expect((await trend(page)).overflow).toBeLessThanOrEqual(0);

  await page.locator("#student-select").selectOption("G9_A01");
  await expect(page.locator("#school-overview")).toBeHidden();
  await page.setViewportSize(DESKTOP);
  await page.locator("#student-select").selectOption("");
  await expect(page.locator("#school-overview")).toBeVisible();
  await expect.poll(async () => (await trend(page)).viewBox).toBe("0 0 1000 300");
  await expect.poll(async () => (await trend(page)).axisFont).toBeGreaterThan(13);
});

test("切換指標的按鈕與「看每週的數字」至少 44px 高", async ({ page }) => {
  await openTeacher(page, TABLET);
  const heights = await page.locator(".ov-seg button, .ov-details summary").evaluateAll(
    (items) => items.map((el) => el.getBoundingClientRect().height));
  expect(heights.length).toBe(3);
  for (const height of heights) expect(height).toBeGreaterThanOrEqual(43.5);
});
