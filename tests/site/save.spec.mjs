// 010：單人遊戲的成績 payload 是登入的學生：年級、個案編號、場域來自 /auth/me，第幾天是登入時填的。
import { test, expect } from "@playwright/test";
import { STUDENT, loginAs, recordWrites, saveMidStage } from "../support/helpers.mjs";

const GAMES = ["DAT", "EFT", "TGame", "IM"];

// 直接呼叫各遊戲的存檔，中場與全部完成時也是用它。
async function openGameAndSave(page, game, session) {
  const writes = await recordWrites(page);
  const warnings = [];
  page.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  await loginAs(page, session);
  await page.goto(`${game}/single.html`);
  await saveMidStage(page, game);
  await page.waitForTimeout(300);
  return { writes, warnings };
}

for (const game of GAMES) {
  test(`${game}_single：學生登入時照常送出，payload 是登入學生`, async ({ page }) => {
    const { writes } = await openGameAndSave(page, game, STUDENT);
    // 只看送出的成績：沒有這一局的成績票時後端退回，頁面接著回報被退回的成績（/api/sessions/rejections，#139）。
    const sessions = writes.filter((write) => /\/api\/sessions$/.test(write.url));
    expect(sessions).toHaveLength(1);
    expect(sessions[0].method).toBe("POST");
    expect(sessions[0].headers.authorization).toMatch(/^Bearer student-token\./);
    expect(sessions[0].body.data).toMatchObject({ grade: "G9", caseId: "S99", school: "TEST", currentDay: 3, mode: "single" });
    // 後端要求整數毫秒；null 或缺漏會回 422（測試的假伺服器一律回 201，這裡要自己檢查）。
    expect(Number.isInteger(sessions[0].body.data.startTime)).toBe(true);
    expect(Number.isInteger(sessions[0].body.data.endTime)).toBe(true);
    expect(sessions[0].body.data.endTime).toBeGreaterThanOrEqual(sessions[0].body.data.startTime);
  });

  test(`${game}_single：換一位學生登入時用那位的身分與第幾天`, async ({ page }) => {
    const { writes } = await openGameAndSave(page, game, {
      role: "student",
      mode: "single",
      logins: [{ token: "alternate-token", account: "S0077", currentDay: 2 }],
    });
    // 只看送出的成績：沒有這一局的成績票時後端退回，頁面接著回報被退回的成績（/api/sessions/rejections，#139）。
    const sessions = writes.filter((write) => /\/api\/sessions$/.test(write.url));
    expect(sessions).toHaveLength(1);
    expect(sessions[0].body.data).toMatchObject({ grade: "G8", caseId: "S77", school: "T2", currentDay: 2 });
  });
}
