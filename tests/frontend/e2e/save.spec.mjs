// 010：單人遊戲的成績 payload 是登入的學生：年級、個案編號、場域來自 /auth/me，第幾天是登入時填的。
import { test, expect } from "@playwright/test";
import { STUDENT, loginAs, recordWrites } from "./helpers.mjs";

const RESULT = { score: 3, wrong: 1, accuracy: 75, duration: 1000, stage: 3, levelAccuracy: "", avgReactionMs: 500, questionCount: 4, aimRatio: 0.5, focusMs: 500 };

// 直接呼叫各遊戲的存檔函式。中場與全部完成時，皆使用此函式存檔。
// DAT_single 的存檔器在 startGame() 才建立，且須等素材預載完成。測試也等到開局後再呼叫。
const GAMES = [
  { name: "DAT_single", page: "DAT_single/DAT_single.html", save: "window.saveGameDataToBackend", started: "typeof saver !== 'undefined' && !!saver" },
  { name: "EFT_single", page: "EFT_single/EFT_single.html", save: "window.EFTSingle?.saveGameDataToBackend" },
  { name: "TGame_single", page: "TGame_single/index.html", save: "window.submitResult" },
  { name: "IM_single", page: "IM_single/index.html", save: "window.submitResult" },
];

async function waitForGame(page, game) {
  await page.waitForFunction(`typeof ${game.save} === "function"`);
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
    expect(writes).toHaveLength(1);
    expect(writes[0].method).toBe("POST");
    expect(writes[0].headers.authorization).toMatch(/^Bearer student-token\./);
    expect(writes[0].url).toMatch(/\/api\/sessions$/);
    expect(writes[0].body.data).toMatchObject({ grade: "G9", caseId: "S99", school: "TEST", currentDay: 3, mode: "single" });
    // 後端要求整數毫秒；null 或缺漏會回 422（測試的假伺服器一律回 201，這裡要自己檢查）。
    expect(Number.isInteger(writes[0].body.data.startTime)).toBe(true);
    expect(Number.isInteger(writes[0].body.data.endTime)).toBe(true);
    expect(writes[0].body.data.endTime).toBeGreaterThanOrEqual(writes[0].body.data.startTime);
  });

  test(`${game.name}：換一位學生登入時用那位的身分與第幾天`, async ({ page }) => {
    const { writes } = await openGameAndSave(page, game, {
      role: "student",
      mode: "single",
      logins: [{ token: "alternate-token", account: "S0077", currentDay: 2 }],
    });
    expect(writes).toHaveLength(1);
    expect(writes[0].body.data).toMatchObject({ grade: "G8", caseId: "S77", school: "T2", currentDay: 2 });
  });
}
