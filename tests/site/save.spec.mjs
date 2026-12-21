// 010：單人遊戲的成績 payload 是登入的學生：年級、個案編號、場域來自 /auth/me，第幾天是登入時填的。
/* global playId -- DAT／TGame／IM 頁面的頂層變數，在 page.waitForFunction 裡讀 */
import { test, expect } from "@playwright/test";
import { STUDENT, loginAs, recordWrites } from "../support/helpers.mjs";

const RESULT = { score: 3, wrong: 1, accuracy: 75, duration: 1000, stage: 3, levelAccuracy: "", avgReactionMs: 500, questionCount: 4, aimRatio: 0.5, focusMs: 500 };

// 直接呼叫各遊戲的存檔函式。中場與全部完成時，皆使用此函式存檔。
// DAT_single 的 submissionId 在 startGame() 才產生，且須等素材預載完成。測試也等到開局後再呼叫。
// ready、started 要寫成函式：給 waitForFunction 字串時，每次重試都要 eval，頁面的 CSP 會擋下（tests/README.md）。
const GAMES = [
  { name: "DAT_single", page: "DAT/single.html", save: "window.saveGameDataToBackend", ready: () => typeof window.saveGameDataToBackend === "function", started: () => typeof playId !== "undefined" && playId !== "" },
  { name: "EFT_single", page: "EFT/single.html", save: "window.EFTSingle?.saveGameDataToBackend", ready: () => typeof window.EFTSingle?.saveGameDataToBackend === "function" },
  { name: "TGame_single", page: "TGame/single.html", save: "window.submitResult", ready: () => typeof window.submitResult === "function" },
  { name: "IM_single", page: "IM/single.html", save: "window.submitResult", ready: () => typeof window.submitResult === "function" },
];

async function waitForGame(page, game) {
  await page.waitForFunction(game.ready);
  if (game.started) await page.waitForFunction(game.started);
}

async function openGameAndSave(page, game, session) {
  const writes = await recordWrites(page);
  const warnings = [];
  page.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  await loginAs(page, session);
  await page.goto(game.page);
  await waitForGame(page, game);
  writes.length = 0; // 只檢查本次手動存檔。
  await page.evaluate(`${game.save}(${JSON.stringify(RESULT)})`);
  await page.waitForTimeout(300);
  return { writes, warnings };
}

for (const game of GAMES) {
  test(`${game.name}：學生登入時照常送出，payload 是登入學生`, async ({ page }) => {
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

  test(`${game.name}：換一位學生登入時用那位的身分與第幾天`, async ({ page }) => {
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
