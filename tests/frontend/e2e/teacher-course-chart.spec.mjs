// 老師後台：療程趨勢圖。一次一款遊戲，選單換數據，空天用淺色虛線，點圖等於選天。
import { test, expect } from "@playwright/test";
import { TEACHER, loginAs } from "./helpers.mjs";

const TEACHER_PAGE = "Teacher_platform/index.html";

const STUDENTS = [
  { studentKey: "G9_A01", caseId: "A01", school: "TEST", sessionCount: 3, lastPlayedAt: "2026-07-04 03:40:00" },
];

function record(day, stats) {
  return {
    gameType: "DCCS",
    mode: "single",
    currentDay: day,
    startTime: `2026-07-0${day} 03:40:00`,
    stats,
  };
}

const RECORDS = [
  record(1, { stage: 6, accuracy: 0.9, duration: 12500, avgReactionMs: 800, questionCount: 40, correctCount: 36, wrongCount: 4 }),
  record(3, { stage: 6, accuracy: 0.5, duration: 20000, avgReactionMs: 900, questionCount: 40, correctCount: 20, wrongCount: 20 }),
  record(4, { stage: 6, accuracy: 0.6, duration: 18000, avgReactionMs: 850, questionCount: 40, correctCount: 24, wrongCount: 16 }),
];

async function openTeacher(page, { records = RECORDS, failReport = false } = {}) {
  await page.route("**/api/me/students", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ students: STUDENTS }) })
  );
  await page.route("**/api/students/*/report*", (route) => {
    if (failReport) return route.abort("failed");
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ records }) });
  });
  await loginAs(page, TEACHER);
  await page.goto(TEACHER_PAGE);
  await expect(page.locator("#student-select option")).toHaveCount(2);
}

const dayButton = (page, day) => page.locator(`#day-row [data-day="${day}"]`);

async function clickChartDay(page, day) {
  const svg = page.locator("#course-svg");
  const box = await svg.boundingBox();
  const plotLeft = Number(await svg.getAttribute("data-plot-left"));
  const plotRight = Number(await svg.getAttribute("data-plot-right"));
  const plotWidth = Number(await svg.getAttribute("data-plot-width"));
  const viewX = plotLeft + ((day - 1) / 23) * (plotWidth - plotLeft - plotRight);
  await svg.click({ position: { x: box.width * (viewX / plotWidth), y: box.height * 0.45 } });
}

test("選學生後畫出正確率，空天用淺色虛線，點圖會選到同一天", async ({ page }) => {
  await openTeacher(page);
  await expect(page.locator("#course-chart")).toBeHidden();

  await page.selectOption("#student-select", "G9_A01");
  await expect(page.locator("#course-chart")).toBeVisible();
  await expect(page.locator(".course-game.is-selected")).toHaveText("賽道攔截");
  await expect(page.locator("#course-metric")).toHaveValue("accuracy");
  await expect(page.locator("#course-readout")).toContainText("賽道攔截的正確率");

  const labels = await page.locator("#course-svg text").allTextContents();
  expect(labels).toContain("1天");
  expect(labels).toContain("24天");
  expect(labels).toContain("100%");

  await expect(page.locator("#course-svg circle")).toHaveCount(3);
  await expect(page.locator("#course-svg line[stroke-dasharray]")).toHaveCount(1);
  const solid = await page.locator("#course-svg polyline").first().getAttribute("stroke");
  const dashed = await page.locator("#course-svg line[stroke-dasharray]").getAttribute("stroke");
  const fill = await page.locator("#course-svg polygon").first().getAttribute("fill");
  expect(dashed).toBe(fill);
  expect(dashed).not.toBe(solid);

  await clickChartDay(page, 1);
  await expect(dayButton(page, 1)).toHaveClass(/is-selected/);
  await expect(page.locator("#course-readout")).toHaveText("已選第 1 天　正確率 90%");
  await expect(page.locator(".game-card", { hasText: "賽道攔截" }).locator("dd").nth(2)).toHaveText("90%");

  await page.selectOption("#course-metric", "duration");
  await expect(page.locator("#course-readout")).toHaveText("已選第 1 天　遊玩時間 12.5 秒");
  await expect(page.locator(".game-card", { hasText: "賽道攔截" }).locator("dd").nth(0)).toHaveText("12.5 秒");
  await expect(page.locator("#course-svg text").nth(0)).toContainText("秒");

  await page.locator(".course-game", { hasText: "指令出擊" }).click();
  await expect(page.locator("#course-metric option")).toHaveText(["遊玩時間", "平均反應時間", "正確率", "錯誤率"]);

  await page.locator(".course-game", { hasText: "動物追擊令" }).click();
  await expect(page.locator("#course-metric option")).toHaveText([
    "遊玩時間", "平均反應時間", "正確率", "錯誤率", "總題數", "準心對準時長比", "專心時間",
  ]);
});

test("成績讀取失敗時不顯示趨勢圖", async ({ page }) => {
  await openTeacher(page, { failReport: true });
  await page.selectOption("#student-select", "G9_A01");
  await expect(page.locator("#day-prompt")).toHaveText("成績讀取失敗，請檢查網路後重試。");
  await expect(page.locator("#course-chart")).toBeHidden();
});
