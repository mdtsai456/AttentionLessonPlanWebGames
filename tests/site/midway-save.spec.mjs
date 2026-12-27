// 到中場就先送第 3 關成績：之後直接關掉頁面，前三關也已經在後端。
// 同一局的第 3 關與第 6 關共用 submissionId，後端用較高關卡更新同一列。
// 中場那次送失敗時，第 4、5 關按離開會用同一筆重送。
// 漂浮泡泡（EFT）單人與指令出擊（IM）；其他遊戲見各自的測試。
import { test, expect } from '@playwright/test';
import {
  STUDENT, recordWrites, sessionsOf, UUID_V4, failFirstSave, stat, stages, leaveAndConfirm, EFT_STAGE_RUN_MS,
  openEft, openIm, beginImStage, imToMidway,
} from '../support/helpers.mjs';

// ---------------------------------------------------------------------------
// 漂浮泡泡單人
// ---------------------------------------------------------------------------

async function startEft(page, { failMidway = false } = {}) {
  const writes = await recordWrites(page);
  if (failMidway) await failFirstSave(page, writes);
  await openEft(page, STUDENT);
  return writes;
}

async function eftToMidway(page) {
  for (let stage = 1; stage <= 3; stage++) {
    await page.clock.runFor(EFT_STAGE_RUN_MS);
    if (stage < 3) await page.click('#stage-continue');
  }
  await expect(page.locator('#mid-break')).toBeVisible();
}

test('EFT 單人：一進中場就送出第 3 關，不用按任何按鈕；關掉頁面也不會再少', async ({ page }) => {
  const writes = await startEft(page);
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
  const writes = await startEft(page);
  await eftToMidway(page);
  await page.click('#mid-continue');
  for (let stage = 4; stage <= 6; stage++) {
    await page.clock.runFor(EFT_STAGE_RUN_MS);
    if (stage < 6) await page.click('#stage-continue');
  }
  await expect(page.locator('[data-ui="results"]')).toBeVisible();
  await expect.poll(() => stages(writes)).toEqual([3, 6]);
  const [midway, final] = sessionsOf(writes).map((request) => request.body);
  expect(final.data.submissionId).toBe(midway.data.submissionId);
  expect(stat(final, 'questionCount')).toBe(30);
});

test('EFT 單人：中場那次送失敗，第 4 關離開時用同一筆重送', async ({ page }) => {
  const writes = await startEft(page, { failMidway: true });
  await eftToMidway(page);
  await expect.poll(() => stages(writes)).toEqual([3]);
  const failed = sessionsOf(writes)[0].body;
  await page.click('#mid-continue');
  await page.clock.runFor(20_000);
  await leaveAndConfirm(page);
  expect(stages(writes)).toEqual([3, 3]);
  const resent = sessionsOf(writes)[1].body;
  expect(resent.data.submissionId).toBe(failed.data.submissionId);
  // 重送的仍是前三關的成績，不含第 4 關的 20 秒。
  expect(stat(resent, 'questionCount')).toBe(stat(failed, 'questionCount'));
  expect(stat(resent, 'levelAccuracy')).toBe('0,0,0');
});

test('EFT 單人：再玩一次是新的一局，換新的 submissionId', async ({ page }) => {
  const writes = await startEft(page);
  await eftToMidway(page);
  await page.click('#mid-continue');
  for (let stage = 4; stage <= 6; stage++) {
    await page.clock.runFor(EFT_STAGE_RUN_MS);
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

async function startIm(page, { failMidway = false } = {}) {
  const writes = await recordWrites(page);
  if (failMidway) await failFirstSave(page, writes);
  await openIm(page);
  return writes;
}

test('IM：一進中場就送出第 3 關，不用按任何按鈕', async ({ page }) => {
  const writes = await startIm(page);
  await imToMidway(page);
  await expect.poll(() => stages(writes)).toEqual([3]);
  const midway = sessionsOf(writes)[0].body;
  expect(midway.data.submissionId).toMatch(UUID_V4);
  expect(stat(midway, 'levelAccuracy')).toBe('1,1,1');
  await page.close();
  expect(stages(writes)).toEqual([3]);
});

test('IM：中場那次送失敗，第 4 關離開時用同一筆重送', async ({ page }) => {
  const writes = await startIm(page, { failMidway: true });
  await imToMidway(page);
  await expect.poll(() => stages(writes)).toEqual([3]);
  const failed = sessionsOf(writes)[0].body;
  await page.locator('#mid-continue').click();
  await expect(page.locator('#problem-title')).toHaveText('第 4 關');
  await beginImStage(page);
  await leaveAndConfirm(page);
  expect(stages(writes)).toEqual([3, 3]);
  const resent = sessionsOf(writes)[1].body;
  expect(resent.data.submissionId).toBe(failed.data.submissionId);
  expect(stat(resent, 'levelAccuracy')).toBe('1,1,1');
});

test('IM：中場已送好，第 4 關離開不重送', async ({ page }) => {
  const writes = await startIm(page);
  await imToMidway(page);
  await expect.poll(() => stages(writes)).toEqual([3]);
  await page.locator('#mid-continue').click();
  await beginImStage(page);
  await leaveAndConfirm(page);
  expect(stages(writes)).toEqual([3]);
});
