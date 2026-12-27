// 漂浮泡泡單人：彈窗內的 Tab 焦點循環、第 3 關檢查點的成績範圍。單人與雙人都要測的在 eft-modes.spec.mjs。
import { test, expect } from '@playwright/test';
import { STUDENT, recordWrites, leaveDialog, sessionsOf, stat, stages, leaveAndConfirm, EFT_STAGE_RUN_MS, openEft } from '../support/helpers.mjs';

async function openSingle(page) {
  const writes = await recordWrites(page);
  await openEft(page, STUDENT);
  return writes;
}

const focusedId = (page) => page.evaluate(() => document.activeElement?.id);

test('#29 中場彈窗內 Tab / Shift+Tab 在兩顆按鈕間循環', async ({ page }) => {
  await openSingle(page);
  await playToMidBreak(page);
  expect(await focusedId(page)).toBe('mid-continue');
  await page.keyboard.press('Tab');
  expect(await focusedId(page)).toBe('mid-lobby');
  await page.keyboard.press('Tab');
  expect(await focusedId(page)).toBe('mid-continue');
  await page.keyboard.press('Shift+Tab');
  expect(await focusedId(page)).toBe('mid-lobby');
  await page.keyboard.press('Shift+Tab');
  expect(await focusedId(page)).toBe('mid-continue');
});

test('#29 結果彈窗內 Tab 可以到「返回遊戲大廳」，不會選到後面的作答按鈕', async ({ page }) => {
  await openSingle(page);
  await playToMidBreak(page);
  await page.click('#mid-continue');
  for (let stage = 4; stage <= 6; stage++) {
    await page.clock.runFor(EFT_STAGE_RUN_MS);
    if (stage < 6) await page.click('#stage-continue');
  }
  await expect(page.locator('[data-action="restart"]')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-action="lobby"]')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#leave-btn')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('[data-action="lobby"]')).toBeFocused();
});

async function playToMidBreak(page) {
  for (let stage = 1; stage <= 3; stage++) {
    await page.clock.runFor(EFT_STAGE_RUN_MS);
    if (stage < 3) await page.click('#stage-continue');
  }
  await expect(page.locator('#mid-break')).toBeVisible();
}

// 中場彈窗自己的 Tab 循環不會跟確認框搶焦點。
test('#41 中場彈窗開著時叫出離開確認：Tab 在確認框內循環，Esc 取消後回到中場彈窗', async ({ page }) => {
  const writes = await openSingle(page);
  await playToMidBreak(page);
  await page.click('#leave-btn');
  await expect(leaveDialog(page)).toBeVisible();
  await expect(leaveDialog(page).getByRole('button', { name: '繼續遊戲', exact: true })).toBeFocused();
  // 遊戲自己的彈窗 Tab 循環不可搶走焦點。
  await page.keyboard.press('Tab');
  await expect(leaveDialog(page).getByRole('button', { name: '離開', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(leaveDialog(page).getByRole('button', { name: '繼續遊戲', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(leaveDialog(page)).toHaveCount(0);
  await expect(page.locator('#mid-break')).toBeVisible();
  await page.waitForTimeout(300);
  // 只有到中場時先送的第 3 關，取消離開不會多送。
  expect(stages(writes)).toEqual([3]);
});

test('#10 中場按返回大廳送的第 3 關成績不含中場等待時間', async ({ page }) => {
  const writes = await openSingle(page);
  for (let stage = 1; stage <= 3; stage++) {
    await page.clock.runFor(EFT_STAGE_RUN_MS);
    if (stage < 3) await page.click('#stage-continue');
  }
  await expect(page.locator('#mid-break')).toBeVisible();
  // 中場停留 60 秒再回大廳。
  await page.clock.runFor(60_000);
  await page.click('#mid-lobby');
  await expect.poll(() => sessionsOf(writes).length).toBe(1);
  const body = sessionsOf(writes)[0].body;
  expect(stat(body, 'EFT_questionCount')).toBe(15);
  expect(stat(body, 'EFT_duration')).toBeLessThan(3 * EFT_STAGE_RUN_MS);
  // R8：endTime 也不含中場的 60 秒。
  expect(Math.abs(body.data.endTime - body.data.startTime - stat(body, 'EFT_duration'))).toBeLessThan(1000);
});

// 第 3 關時間到、「時間到！停止作答」還顯示著（約 1.1 秒）就離開：作答已經結束，這三關要存得到。
test('第 3 關顯示「時間到」時離開：照樣送出第 3 關成績', async ({ page }) => {
  const writes = await openSingle(page);
  for (let stage = 1; stage <= 2; stage++) {
    await page.clock.runFor(EFT_STAGE_RUN_MS);
    await page.click('#stage-continue');
  }
  // 第 1 題馬上答，之後每題等到逾時：第 6 題作答到一半時本關時間到。
  await page.clock.runFor(1_500);
  await page.keyboard.press('ArrowLeft');
  await page.clock.runFor(58_700);
  await expect(page.locator('[data-ui="feedback"]')).toHaveText('時間到！停止作答');
  expect(sessionsOf(writes)).toHaveLength(0);

  await leaveAndConfirm(page);
  expect(sessionsOf(writes)).toHaveLength(1);
  const { body } = sessionsOf(writes)[0];
  expect(stat(body, 'EFT_stage')).toBe(3);
  expect(stat(body, 'EFT_questionCount')).toBe(15);
  expect(stat(body, 'EFT_levelAccuracy').split(',')).toHaveLength(3);
});
