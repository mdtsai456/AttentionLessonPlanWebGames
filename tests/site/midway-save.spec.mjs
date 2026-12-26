// 到中場就先送第 3 關成績：之後直接關掉頁面，前三關也已經在後端。
// 同一局的第 3 關與第 6 關共用 submissionId，後端用較高關卡更新同一列。
// 中場那次送失敗時，第 4、5 關按離開會用同一筆重送。
// 漂浮泡泡（EFT）單人與指令出擊（IM）；其他遊戲見各自的測試。
/* global passStage, state -- IM/app.js 的頂層變數與函式，在 page.evaluate 裡讀 */
import { test, expect } from '@playwright/test';
import { STUDENT, loginAs, recordWrites, leaveDialog, sessionsOf, UUID_V4, failFirstSave, pressStart } from '../support/helpers.mjs';

const STAGE_RUN_MS = 65_000;

const stat = (body, name) => body.data.stats.find((item) => item.apiname.endsWith(`_${name}`))?.value;
const stages = (writes) => sessionsOf(writes).map((request) => stat(request.body, 'stage'));

// ---------------------------------------------------------------------------
// 漂浮泡泡單人
// ---------------------------------------------------------------------------

async function openEft(page, { failMidway = false } = {}) {
  const writes = await recordWrites(page);
  if (failMidway) await failFirstSave(page, writes);
  await loginAs(page, STUDENT);
  await page.clock.install();
  await page.goto('EFT/single.html');
  await pressStart(page);
  await expect(page.locator('[data-ui="bubble-field"] .bubble')).toHaveCount(3);
  return writes;
}

async function eftToMidway(page) {
  for (let stage = 1; stage <= 3; stage++) {
    await page.clock.runFor(STAGE_RUN_MS);
    if (stage < 3) await page.click('#stage-continue');
  }
  await expect(page.locator('#mid-break')).toBeVisible();
}

test('EFT 單人：一進中場就送出第 3 關，不用按任何按鈕；關掉頁面也不會再少', async ({ page }) => {
  const writes = await openEft(page);
  await eftToMidway(page);
  await expect.poll(() => stages(writes)).toEqual([3]);
  const midway = sessionsOf(writes)[0].body;
  expect(midway.data.submissionId).toMatch(UUID_V4);
  expect(stat(midway, 'levelAccuracy')).toBe('0,0,0');
  expect(stat(midway, 'questionCount')).toBe(15);
  await page.close();
  expect(stages(writes)).toEqual([3]);
});

test('EFT 單人：繼續玩完六關，第 6 關沿用中場的 submissionId', async ({ page }) => {
  const writes = await openEft(page);
  await eftToMidway(page);
  await page.click('#mid-continue');
  for (let stage = 4; stage <= 6; stage++) {
    await page.clock.runFor(STAGE_RUN_MS);
    if (stage < 6) await page.click('#stage-continue');
  }
  await expect(page.locator('[data-ui="results"]')).toBeVisible();
  await expect.poll(() => stages(writes)).toEqual([3, 6]);
  const [midway, final] = sessionsOf(writes).map((request) => request.body);
  expect(final.data.submissionId).toBe(midway.data.submissionId);
  expect(stat(final, 'questionCount')).toBe(30);
});

test('EFT 單人：中場那次送失敗，第 4 關離開時用同一筆重送', async ({ page }) => {
  const writes = await openEft(page, { failMidway: true });
  await eftToMidway(page);
  await expect.poll(() => stages(writes)).toEqual([3]);
  const failed = sessionsOf(writes)[0].body;
  await page.click('#mid-continue');
  await page.clock.runFor(20_000);
  await page.click('#leave-btn');
  await leaveDialog(page).getByRole('button', { name: '離開', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  expect(stages(writes)).toEqual([3, 3]);
  const resent = sessionsOf(writes)[1].body;
  expect(resent.data.submissionId).toBe(failed.data.submissionId);
  // 重送的仍是前三關的成績，不含第 4 關的 20 秒。
  expect(stat(resent, 'questionCount')).toBe(stat(failed, 'questionCount'));
  expect(stat(resent, 'levelAccuracy')).toBe('0,0,0');
});

test('EFT 單人：再玩一次是新的一局，換新的 submissionId', async ({ page }) => {
  const writes = await openEft(page);
  await eftToMidway(page);
  await page.click('#mid-continue');
  for (let stage = 4; stage <= 6; stage++) {
    await page.clock.runFor(STAGE_RUN_MS);
    if (stage < 6) await page.click('#stage-continue');
  }
  await expect(page.locator('[data-ui="results"]')).toBeVisible();
  await expect.poll(() => stages(writes)).toEqual([3, 6]);
  await page.click('[data-action="restart"]');
  await eftToMidway(page);
  await expect.poll(() => stages(writes)).toEqual([3, 6, 3]);
  const ids = sessionsOf(writes).map((request) => request.body.data.submissionId);
  expect(ids[2]).not.toBe(ids[0]);
});

// ---------------------------------------------------------------------------
// 指令出擊
// ---------------------------------------------------------------------------

async function beginImStage(page) {
  // 用鍵盤按「開始」：它和上一關過關畫面的「繼續」在同一個位置，滑鼠接連點這兩顆會被當成連點擋下（shared/tap-guard.js）。
  await page.locator('#start-stage-btn').press('Enter');
  await page.waitForFunction(() => state.stageLive && !state.busy);
}

async function openIm(page, { failMidway = false } = {}) {
  const writes = await recordWrites(page);
  if (failMidway) await failFirstSave(page, writes);
  await loginAs(page, STUDENT);
  await page.goto('IM/single.html');
  await page.waitForFunction(() => typeof state !== 'undefined' && state.task && state.rooms.length);
  return writes;
}

async function imToMidway(page) {
  for (let stage = 1; stage <= 3; stage++) {
    await expect(page.locator('#problem-title')).toHaveText(`第 ${stage} 關`);
    await beginImStage(page);
    await page.evaluate(() => passStage());
    if (stage < 3) await page.locator('#stage-continue').click();
  }
  await expect(page.locator('#mid-break')).toBeVisible();
}

test('IM：一進中場就送出第 3 關，不用按任何按鈕', async ({ page }) => {
  const writes = await openIm(page);
  await imToMidway(page);
  await expect.poll(() => stages(writes)).toEqual([3]);
  const midway = sessionsOf(writes)[0].body;
  expect(midway.data.submissionId).toMatch(UUID_V4);
  expect(stat(midway, 'levelAccuracy')).toBe('1,1,1');
  await page.close();
  expect(stages(writes)).toEqual([3]);
});

test('IM：中場那次送失敗，第 4 關離開時用同一筆重送', async ({ page }) => {
  const writes = await openIm(page, { failMidway: true });
  await imToMidway(page);
  await expect.poll(() => stages(writes)).toEqual([3]);
  const failed = sessionsOf(writes)[0].body;
  await page.locator('#mid-continue').click();
  await expect(page.locator('#problem-title')).toHaveText('第 4 關');
  await beginImStage(page);
  await page.locator('#leave-btn').click();
  await leaveDialog(page).getByRole('button', { name: '離開', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  expect(stages(writes)).toEqual([3, 3]);
  const resent = sessionsOf(writes)[1].body;
  expect(resent.data.submissionId).toBe(failed.data.submissionId);
  expect(stat(resent, 'levelAccuracy')).toBe('1,1,1');
});

test('IM：中場已送好，第 4 關離開不重送', async ({ page }) => {
  const writes = await openIm(page);
  await imToMidway(page);
  await expect.poll(() => stages(writes)).toEqual([3]);
  await page.locator('#mid-continue').click();
  await beginImStage(page);
  await page.locator('#leave-btn').click();
  await leaveDialog(page).getByRole('button', { name: '離開', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  expect(stages(writes)).toEqual([3]);
});
