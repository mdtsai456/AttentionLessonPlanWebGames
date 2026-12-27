// 漂浮泡泡雙人：存檔時機、重複送出、中場離開、startTime。單人與雙人都要測的在 eft-modes.spec.mjs。
// 用 page.clock 快轉關卡時間；兩位玩家都不作答，每關固定 5 題逾時算錯。
import { test, expect } from '@playwright/test';
import {
  DOUBLE, recordWrites, saveFailedDialog, leaveDialog, sessionsOf, watchNativeDialogs, stat, stages,
  leaveAndConfirm, EFT_STAGE_RUN_MS, openEft,
} from '../support/helpers.mjs';

async function openDouble(page, options) {
  const writes = await recordWrites(page);
  await openEft(page, DOUBLE, options);
  return writes;
}

// 快轉一關並確認兩人都停在該關結束畫面（第 3 關是中場，第 6 關是結果）。
async function runStage(page, stage) {
  await page.clock.runFor(EFT_STAGE_RUN_MS);
  if (stage === 3) {
    await expect(page.locator('#mid-break')).toBeVisible();
  } else if (stage === 6) {
    await expect(page.locator('.player-1 [data-ui="results"]')).toBeVisible();
    await expect(page.locator('.player-2 [data-ui="results"]')).toBeVisible();
  } else {
    await expect(page.locator('#stage-clear')).toBeVisible();
  }
}

async function continueAfter(page, stage) {
  if (stage === 3) await page.click('#mid-continue');
  else await page.click('#stage-continue');
}

// 從頭打到第 lastStage 關結束；第 6 關之前的每關都按繼續。
async function playStages(page, fromStage, lastStage) {
  for (let stage = fromStage; stage <= lastStage; stage++) {
    await runStage(page, stage);
    if (stage < lastStage && stage < 6) await continueAfter(page, stage);
  }
}

test('#5 六關打完兩位玩家各送一筆第 6 關成績，共用 submissionId 且只送一次', async ({ page }) => {
  const writes = await openDouble(page);
  const nativeDialogs = watchNativeDialogs(page);
  await playStages(page, 1, 6);
  // 中場各先送一筆第 3 關，打完再各送一筆第 6 關（同一個 submissionId，後端更新同一列）。
  await expect.poll(() => sessionsOf(writes).length, { timeout: 5000 }).toBe(4);
  const midway = sessionsOf(writes).slice(0, 2);
  const sessions = sessionsOf(writes).slice(2);
  expect(midway.map((request) => stat(request.body, 'EFT_stage'))).toEqual([3, 3]);
  expect(sessions.map((request) => request.body.data.submissionId))
    .toEqual(midway.map((request) => request.body.data.submissionId));
  expect(sessions.map((request) => stat(request.body, 'EFT_stage'))).toEqual([6, 6]);
  expect(sessions.map((request) => request.body.data.caseId).sort()).toEqual(['S88', 'S99']);
  expect(sessions.map((request) => stat(request.body, 'EFT_questionCount'))).toEqual([30, 30]);
  expect(sessions[0].body.data.submissionId).toBe(sessions[1].body.data.submissionId);

  // 打完後按離開不再詢問（雙人的結果卡沒有「返回」），也不可重送第 6 關。
  await page.click('#leave-btn');
  await page.waitForURL('**/Select/index.html');
  expect(sessionsOf(writes)).toHaveLength(4);
  expect(nativeDialogs).toEqual([]);
});

test('#6 連點兩下離開只開一個確認框，確定後每位玩家只送一筆', async ({ page }) => {
  const writes = await openDouble(page);
  const nativeDialogs = watchNativeDialogs(page);
  await playStages(page, 1, 3);
  await page.click('#mid-continue');
  await page.clock.runFor(10_000);
  // 直接派送兩次 click，不等第一次的確認框。
  await page.evaluate(() => {
    const button = document.getElementById('leave-btn');
    button.click();
    button.click();
  });
  await expect(leaveDialog(page)).toHaveCount(1);
  await leaveDialog(page).getByRole('button', { name: '離開', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  expect(sessionsOf(writes)).toHaveLength(2);
  expect(nativeDialogs).toEqual([]);
});

test('#6 再玩一次之後送的成績換新的 submissionId', async ({ page }) => {
  const writes = await openDouble(page);
  await playStages(page, 1, 6);
  await expect.poll(() => sessionsOf(writes).length, { timeout: 5000 }).toBe(4);
  const firstPlayId = sessionsOf(writes)[0].body.data.submissionId;

  // 任一人按「再玩一次」兩人一起開新局（與 tianjin 分支的規則一致）。
  await page.click('.player-1 [data-action="restart"]');
  await expect(page.locator('.player-1 [data-ui="results"]')).toBeHidden();
  await expect(page.locator('.player-2 [data-ui="results"]')).toBeHidden();
  await playStages(page, 1, 3);
  await page.click('#mid-continue');
  await leaveAndConfirm(page);
  // 第二局只有中場先送的兩筆第 3 關；離開不重送。
  expect(sessionsOf(writes)).toHaveLength(6);
  const second = sessionsOf(writes).slice(4);
  expect(second.map((request) => stat(request.body, 'EFT_stage'))).toEqual([3, 3]);
  expect(second[0].body.data.submissionId).toBe(second[1].body.data.submissionId);
  // 新的一局換新的 submissionId，不會蓋掉上一局。
  expect(second[0].body.data.submissionId).not.toBe(firstPlayId);
});

test('#20 中場畫面上仍點得到離開，並送出兩人第 3 關成績', async ({ page }) => {
  const writes = await openDouble(page);
  await playStages(page, 1, 3);
  const onTop = await page.evaluate(() => {
    const rect = document.getElementById('leave-btn').getBoundingClientRect();
    return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.id;
  });
  expect(onTop).toBe('leave-btn');
  await leaveAndConfirm(page, { timeout: 3000 });
  expect(stages(writes)).toEqual([3, 3]);
});

test('#28 startTime 是牆上時間，不是暫停後的遊戲時鐘', async ({ page }) => {
  const writes = await openDouble(page, { clock: false });
  // 模擬返回 bfcache 等驗證時暫停 1.5 秒。
  await page.evaluate(() => window.WebGameRuntime.pause());
  await page.waitForTimeout(1500);
  const wallStart = await page.evaluate(async () => {
    window.WebGameRuntime.resume();
    const { players } = await import(document.querySelector('script[type="module"][src*="double.js"]').src);
    const startedAt = Date.now();
    players.forEach((player) => player.startGame());
    await players[0].save(3);
    return startedAt;
  });
  await expect.poll(() => sessionsOf(writes).length).toBe(1);
  const startTime = sessionsOf(writes)[0].body.data.startTime;
  expect(Math.abs(startTime - wallStart)).toBeLessThan(300);
});

test('兩位玩家共用一個 UUID v4 的 submissionId，不送 pairId（後端推導 pair_id，#196）', async ({ page }) => {
  const writes = await openDouble(page);
  await playStages(page, 1, 3);
  await leaveAndConfirm(page);
  const sessions = sessionsOf(writes);
  expect(sessions).toHaveLength(2);
  expect(sessions[0].body.data.submissionId)
    .toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(sessions[1].body.data.submissionId).toBe(sessions[0].body.data.submissionId);
  expect(sessions.every((request) => !('pairId' in request.body.data))).toBe(true);
});

// 被後端明確拒絕（400 等）的檢查點送幾次都會被拒：同一頁再存一次（例如中場繼續後再按離開）不再送，
// 直接說系統沒有收下、請告訴老師（#187，WebGameOutbox.submit）。送失敗（連不上、5xx）的才會重送。
test('伺服器明確拒絕（400）的檢查點，下次存檔不再重送，提示請告訴老師', async ({ page }) => {
  const writes = await openDouble(page);
  const rejected = [];
  await page.route('**/api/sessions', (route) => {
    rejected.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, contentType: 'application/json', body: '{"detail":"x"}' });
  });
  await playStages(page, 1, 3);
  await expect.poll(() => rejected.length).toBe(2);
  await page.click('#mid-continue');
  await page.click('#leave-btn');
  await leaveDialog(page).getByRole('button', { name: '離開', exact: true }).click();
  const failed = saveFailedDialog(page);
  await expect(failed).toContainText('系統沒有收下這筆成績');
  await failed.getByRole('button', { name: '先離開', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  expect(rejected.map((body) => stat(body, 'EFT_stage'))).toEqual([3, 3]);
  expect(sessionsOf(writes)).toEqual([]);
});

test('一位先結束、另一位還在顯示「時間到」：等那一位收尾才出現過關畫面', async ({ page }) => {
  await openDouble(page);
  // 玩家二第 1 題馬上答，60 秒時還在作答，「時間到」顯示到 61.1 秒；玩家一都不答，60.5 秒就結束。
  await page.clock.runFor(1_500);
  await page.keyboard.press('ArrowLeft');
  await page.clock.runFor(59_200);
  await expect(page.locator('.player-1 [data-ui="feedback"]')).toHaveText('第 1 關已結束，等待另一位玩家');
  await expect(page.locator('.player-2 [data-ui="feedback"]')).toHaveText('時間到！停止作答');
  await expect(page.locator('#stage-clear')).toBeHidden();
  await page.clock.runFor(1_000);
  await expect(page.locator('#stage-clear')).toBeVisible();
});
