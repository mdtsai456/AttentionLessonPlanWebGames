// 漂浮泡泡、指令出擊離開時的存檔：送失敗或後端 10 秒沒回應要出現「成績還沒存好」，
// 可以再試一次（同一個 submissionId）或放棄離開；不能卡在按鈕停用的畫面，也不能默默丟掉成績。
// 勇闖迷宮的同一組情境在 tools/tgame-tests/suite.mjs。
/* global passStage, state -- IM_single/app.js 的頂層變數與函式，在 page.evaluate 裡讀 */
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, loginAs, recordWrites } from './helpers.mjs';

const STAGE_RUN_MS = 65_000;

const leaveDialog = (page) => page.getByRole('dialog', { name: '確定要離開嗎？' });
const failedDialog = (page) => page.getByRole('alertdialog', { name: '成績還沒存好' });
const retryButton = (page) => failedDialog(page).getByRole('button', { name: '再試一次', exact: true });
const sessionsOf = (writes) => writes.filter((request) => /\/api\/sessions$/.test(request.url));
const stat = (body, name) => body.data.stats.find((item) => item.apiname.endsWith(`_${name}`))?.value;

/**
 * 成績送出的開關：mode 是 'fail' 時回 500、'hang' 時不回應、'ok' 時交給 recordWrites 照常回 201。
 * 失敗與卡住的請求記在 attempts。要在 recordWrites 之後呼叫（後註冊的 route 先處理）。
 */
async function controlSaves(page, initial) {
  const control = { mode: initial, attempts: [] };
  await page.route('**/api/sessions', async (route) => {
    if (control.mode === 'ok') return route.fallback();
    control.attempts.push(route.request().postDataJSON());
    if (control.mode === 'fail') {
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"測試失敗"}' });
    }
    if (control.mode === 'reject') {
      return route.fulfill({ status: 422, contentType: 'application/json', body: '{"detail":"數值超出範圍"}' });
    }
    // hang：不回應，等頁面自己逾時中斷。
  });
  return control;
}

async function confirmLeave(page) {
  await page.click('#leave-btn');
  await leaveDialog(page).getByRole('button', { name: '離開', exact: true }).click();
}

// ---------------------------------------------------------------------------
// 漂浮泡泡單人
// ---------------------------------------------------------------------------

async function openEft(page, mode) {
  const writes = await recordWrites(page);
  const control = await controlSaves(page, mode);
  await loginAs(page, STUDENT);
  await page.clock.install();
  await page.goto('EFT_single/EFT_single.html');
  await expect(page.locator('#bubble-field .bubble')).toHaveCount(3);
  return { writes, control };
}

async function eftRunStages(page, from, to) {
  for (let stage = from; stage <= to; stage++) {
    await page.clock.runFor(STAGE_RUN_MS);
    if (stage !== 3 && stage !== 6) await page.click('.shared-stage-clear-btn');
  }
}

test('EFT 單人：離開時存檔失敗會提示，再試一次成功才回選遊戲頁', async ({ page }) => {
  const { writes, control } = await openEft(page, 'fail');
  await eftRunStages(page, 1, 3);
  await expect(page.locator('#mid-break-modal')).toBeVisible();
  await expect.poll(() => control.attempts.length).toBe(1);
  await page.click('#btn-continue');
  await page.clock.runFor(5_000);

  await confirmLeave(page);
  await expect(failedDialog(page)).toBeVisible();
  expect(page.url()).toContain('EFT_single');
  expect(await page.evaluate(() => window.WebGameRuntime.paused)).toBe(true);
  expect(control.attempts).toHaveLength(2);

  // 再試一次仍失敗：提示留著，按鈕恢復可按。
  await retryButton(page).click();
  await expect.poll(() => control.attempts.length).toBe(3);
  await expect(retryButton(page)).toBeEnabled();

  control.mode = 'ok';
  await retryButton(page).click();
  await page.waitForURL('**/Select/index.html');
  const saved = sessionsOf(writes);
  expect(saved).toHaveLength(1);
  expect(stat(saved[0].body, 'stage')).toBe(3);
  expect(saved[0].body.data.submissionId).toBe(control.attempts[0].data.submissionId);
});

// #125 第 1 項：後端明確拒絕（422）和網路問題要顯示不同的訊息。
test('EFT 單人：後端回 422 時說系統沒有收下、請告訴老師，不說網路不穩；500 才說網路不穩', async ({ page }) => {
  const { control } = await openEft(page, 'fail');
  await eftRunStages(page, 1, 3);
  await expect(page.locator('#mid-break-modal')).toBeVisible();
  await expect.poll(() => control.attempts.length).toBe(1);
  await page.click('#btn-continue');
  await page.clock.runFor(5_000);

  await confirmLeave(page);
  await expect(failedDialog(page)).toBeVisible();
  await expect(failedDialog(page)).toContainText('可能是網路不穩');
  await expect(failedDialog(page).getByRole('button', { name: '先離開，之後補送', exact: true })).toBeVisible();

  // 換成 422 再試：訊息跟著這一次的原因走。
  control.mode = 'reject';
  await retryButton(page).click();
  await expect(failedDialog(page)).toContainText('系統沒有收下這筆成績');
  await expect(failedDialog(page)).toContainText('請告訴老師');
  await expect(failedDialog(page)).not.toContainText('網路不穩');
  await expect(failedDialog(page).getByRole('button', { name: '先離開', exact: true })).toBeVisible();

  // 被拒的關卡再試一次也不會成功，所以不再送（#187）：訊息不變，也沒有多一次請求。
  const attempts = control.attempts.length;
  await retryButton(page).click();
  await expect(retryButton(page)).toBeEnabled();
  await expect(failedDialog(page)).toContainText('系統沒有收下這筆成績');
  expect(control.attempts).toHaveLength(attempts);

  // 被拒的成績有留底，離開後不會丟。
  await failedDialog(page).getByRole('button', { name: '先離開', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  await expect(page.locator('#unsent-notice')).toContainText('這台電腦有 1 筆成績');
});

test('EFT 單人：中場返回時後端沒回應，10 秒後提示，可以先離開，成績留著之後補送', async ({ page }) => {
  const { writes, control } = await openEft(page, 'hang');
  await eftRunStages(page, 1, 3);
  await expect(page.locator('#mid-break-modal')).toBeVisible();
  await expect.poll(() => control.attempts.length).toBe(1);

  await page.click('#btn-lobby');
  await page.clock.runFor(5_000);
  await expect(failedDialog(page)).toHaveCount(0);
  await page.clock.runFor(5_500);
  await expect(failedDialog(page)).toBeVisible();

  await failedDialog(page).getByRole('button', { name: '先離開，之後補送', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  expect(sessionsOf(writes)).toHaveLength(0);
});

test('EFT 單人：第 6 關成績送失敗時按再玩一次，先提示、存好才開新局', async ({ page }) => {
  const { writes, control } = await openEft(page, 'ok');
  await eftRunStages(page, 1, 3);
  await page.click('#btn-continue');
  control.mode = 'fail';
  await eftRunStages(page, 4, 6);
  await expect(page.locator('#results')).toBeVisible();
  await expect.poll(() => control.attempts.length).toBe(1);

  await page.click('#restart');
  await expect(failedDialog(page)).toBeVisible();
  await expect(failedDialog(page).getByRole('button', { name: '之後補送，再玩一次', exact: true })).toBeVisible();
  await expect(page.locator('#results')).toBeVisible();

  control.mode = 'ok';
  await retryButton(page).click();
  await expect(failedDialog(page)).toHaveCount(0);
  await expect(page.locator('#results')).toBeHidden();
  const stages = sessionsOf(writes).map((request) => stat(request.body, 'stage'));
  expect(stages).toEqual([3, 6]);
});

// ---------------------------------------------------------------------------
// 漂浮泡泡雙人
// ---------------------------------------------------------------------------

test('EFT 雙人：離開時兩人存檔失敗會提示，再試一次成功才回選遊戲頁', async ({ page }) => {
  const writes = await recordWrites(page);
  const control = await controlSaves(page, 'fail');
  await loginAs(page, DOUBLE);
  await page.clock.install();
  await page.goto('EFT_double/EFT_double.html');
  await expect(page.locator('.player-1 [data-ui="bubble-field"] .bubble')).toHaveCount(3);
  await expect(page.locator('.player-2 [data-ui="bubble-field"] .bubble')).toHaveCount(3);
  for (let stage = 1; stage <= 3; stage++) {
    await page.clock.runFor(STAGE_RUN_MS);
    if (stage < 3) await page.click('.shared-stage-clear-btn');
  }
  await expect(page.locator('#mid-break')).toBeVisible();
  await expect.poll(() => control.attempts.length).toBe(2);

  await page.click('#mid-lobby');
  await expect(failedDialog(page)).toBeVisible();
  expect(page.url()).toContain('EFT_double');

  control.mode = 'ok';
  await retryButton(page).click();
  await page.waitForURL('**/Select/index.html');
  const saved = sessionsOf(writes);
  expect(saved.map((request) => stat(request.body, 'stage'))).toEqual([3, 3]);
  expect(new Set(saved.map((request) => request.body.data.caseId)).size).toBe(2);
});

// ---------------------------------------------------------------------------
// 指令出擊
// ---------------------------------------------------------------------------

async function openIm(page, mode) {
  const writes = await recordWrites(page);
  const control = await controlSaves(page, mode);
  await loginAs(page, STUDENT);
  await page.goto('IM_single/index.html');
  await page.waitForFunction(() => typeof state !== 'undefined' && state.task && state.rooms.length);
  return { writes, control };
}

async function imToMidway(page) {
  for (let stage = 1; stage <= 3; stage++) {
    await expect(page.locator('#problem-title')).toHaveText(`第 ${stage} 關`);
    await page.locator('#start-stage-btn').click();
    await page.waitForFunction(() => state.stageLive && !state.busy);
    await page.evaluate(() => passStage());
    if (stage < 3) await page.locator('.shared-stage-clear-btn').click();
  }
  await expect(page.locator('#midway-panel')).toBeVisible();
}

test('IM：離開時存檔失敗會提示，再試一次成功才回選遊戲頁', async ({ page }) => {
  const { writes, control } = await openIm(page, 'fail');
  await imToMidway(page);
  await expect.poll(() => control.attempts.length).toBe(1);
  await page.locator('#continue-btn').click();
  await expect(page.locator('#problem-title')).toHaveText('第 4 關');

  await confirmLeave(page);
  await expect(failedDialog(page)).toBeVisible();
  expect(page.url()).toContain('IM_single');

  control.mode = 'ok';
  await retryButton(page).click();
  await page.waitForURL('**/Select/index.html');
  const saved = sessionsOf(writes);
  expect(saved).toHaveLength(1);
  expect(stat(saved[0].body, 'stage')).toBe(3);
  expect(saved[0].body.data.submissionId).toBe(control.attempts[0].data.submissionId);
});

test('IM：中場返回時後端沒回應，10 秒後提示，可以先離開，成績留著之後補送', async ({ page }) => {
  test.setTimeout(60_000);
  const { writes, control } = await openIm(page, 'hang');
  await imToMidway(page);
  await expect.poll(() => control.attempts.length).toBe(1);

  await page.locator('#midway-back-btn').click();
  // 真實時間：中場自動送的那次 10 秒逾時後才提示。
  await expect(failedDialog(page)).toBeVisible({ timeout: 15_000 });
  await failedDialog(page).getByRole('button', { name: '先離開，之後補送', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  expect(sessionsOf(writes)).toHaveLength(0);
});
