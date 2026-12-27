// 漂浮泡泡單人：彈窗內的 Tab 焦點循環、第 3 關檢查點的成績範圍。
import { test, expect } from '@playwright/test';
import { STUDENT, loginAs, recordWrites, waitForPageScripts, leaveDialog, sessionsOf, watchNativeDialogs, pressStart } from '../support/helpers.mjs';

const STAGE_RUN_MS = 65_000;

async function leaveAndConfirm(page) {
  await page.click('#leave-btn');
  await leaveDialog(page).getByRole('button', { name: '離開', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
}
const stat = (body, name) => body.data.stats.find((item) => item.apiname === name)?.value;

async function openSingle(page, { clock = false } = {}) {
  const writes = await recordWrites(page);
  await loginAs(page, STUDENT);
  if (clock) await page.clock.install();
  await page.goto('EFT/single.html');
  await pressStart(page);
  await expect(page.locator('[data-ui="bubble-field"] .bubble')).toHaveCount(3);
  return writes;
}

const focusedId = (page) => page.evaluate(() => document.activeElement?.id);

test('#29 中場彈窗內 Tab / Shift+Tab 在兩顆按鈕間循環', async ({ page }) => {
  await openSingle(page, { clock: true });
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
  await openSingle(page, { clock: true });
  await playToMidBreak(page);
  await page.click('#mid-continue');
  for (let stage = 4; stage <= 6; stage++) {
    await page.clock.runFor(STAGE_RUN_MS);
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
    await page.clock.runFor(STAGE_RUN_MS);
    if (stage < 3) await page.click('#stage-continue');
  }
  await expect(page.locator('#mid-break')).toBeVisible();
}

test('#41 離開→繼續遊戲不多送、遊戲照常；再離開並確定也不重送中場已送的第 3 關', async ({ page }) => {
  const writes = await openSingle(page, { clock: true });
  const nativeDialogs = watchNativeDialogs(page);
  await playToMidBreak(page);
  await page.click('#mid-continue');
  await page.clock.runFor(10_000);

  await page.click('#leave-btn');
  await expect(leaveDialog(page)).toBeVisible();
  expect(await page.evaluate(() => window.WebGameRuntime.paused)).toBe(true);
  // 確認框開著時本關時間不走。
  const frozen = await page.locator('[data-ui="remaining"]').textContent();
  await page.clock.runFor(10_000);
  await expect(page.locator('[data-ui="remaining"]')).toHaveText(frozen);
  await leaveDialog(page).getByRole('button', { name: '繼續遊戲', exact: true }).click();
  await expect(leaveDialog(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  // 只有中場先送的第 3 關，取消離開不會多送。
  expect(sessionsOf(writes).map((request) => stat(request.body, 'EFT_stage'))).toEqual([3]);
  expect(new URL(page.url()).pathname).toBe('/EFT/single.html');
  expect(await page.evaluate(() => window.WebGameRuntime.paused)).toBe(false);
  await expect(page.locator('#leave-btn')).toBeEnabled();
  // 取消後第 4 關照常進行。
  await page.clock.runFor(10_000);
  await expect(page.locator('[data-ui="remaining"]')).not.toHaveText(frozen);

  await leaveAndConfirm(page);
  expect(sessionsOf(writes).map((request) => stat(request.body, 'EFT_stage'))).toEqual([3]);
  expect(nativeDialogs).toEqual([]);
});

// 關卡之間的過關畫面（shared/ui.css，z-index 200）不能蓋住「離開」（#55）：
// 按得到、照常先確認；取消回到過關畫面，確定後還沒打完第 3 關，什麼都不送直接回大廳。
test('#55 過關畫面開著時點得到「離開」：先確認，取消回到過關畫面，確定後不送成績回大廳', async ({ page }) => {
  const writes = await openSingle(page, { clock: true });
  await waitForPageScripts(page);
  const nativeDialogs = watchNativeDialogs(page);
  await page.clock.runFor(STAGE_RUN_MS);
  await expect(page.locator('#stage-clear')).toBeVisible();
  const onTop = await page.evaluate(() => {
    const rect = document.getElementById('leave-btn').getBoundingClientRect();
    return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.id;
  });
  expect(onTop).toBe('leave-btn');

  await page.click('#leave-btn', { timeout: 3000 });
  await expect(leaveDialog(page)).toBeVisible();
  await leaveDialog(page).getByRole('button', { name: '繼續遊戲', exact: true }).click();
  await expect(leaveDialog(page)).toHaveCount(0);
  await expect(page.locator('#stage-clear')).toBeVisible();
  await expect(page.locator('#leave-btn')).toBeEnabled();

  await leaveAndConfirm(page);
  expect(sessionsOf(writes)).toHaveLength(0);
  expect(nativeDialogs).toEqual([]);
});

// 中場彈窗自己的 Tab 循環不會跟確認框搶焦點。
test('#41 中場彈窗開著時叫出離開確認：Tab 在確認框內循環，Esc 取消後回到中場彈窗', async ({ page }) => {
  const writes = await openSingle(page, { clock: true });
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
  expect(sessionsOf(writes).map((request) => stat(request.body, 'EFT_stage'))).toEqual([3]);
});

test('#41 中場「返回遊戲大廳」不用確認，送第 3 關後直接回大廳', async ({ page }) => {
  const writes = await openSingle(page, { clock: true });
  const nativeDialogs = watchNativeDialogs(page);
  await playToMidBreak(page);
  await page.click('#mid-lobby');
  await page.waitForURL('**/Select/index.html');
  expect(sessionsOf(writes).map((request) => stat(request.body, 'EFT_stage'))).toEqual([3]);
  expect(nativeDialogs).toEqual([]);
});

test('#10 第 4 關中途離開，第 3 關檢查點只含前 3 關的資料', async ({ page }) => {
  const writes = await openSingle(page, { clock: true });
  for (let stage = 1; stage <= 3; stage++) {
    await page.clock.runFor(STAGE_RUN_MS);
    if (stage < 3) {
      await expect(page.locator('#stage-clear')).toBeVisible();
      await page.click('#stage-continue');
    }
  }
  await expect(page.locator('#mid-break')).toBeVisible();
  await page.click('#mid-continue');
  // 第 4 關再跑 30 秒：多 2 題逾時算錯。
  await page.clock.runFor(30_000);
  await leaveAndConfirm(page);
  expect(sessionsOf(writes)).toHaveLength(1);
  const body = sessionsOf(writes)[0].body;
  expect(stat(body, 'EFT_stage')).toBe(3);
  expect(stat(body, 'EFT_questionCount')).toBe(15);
  expect(stat(body, 'EFT_wrong')).toBe(15);
  expect(stat(body, 'EFT_levelAccuracy')).toBe('0,0,0');
  expect(stat(body, 'EFT_duration')).toBeLessThan(3 * STAGE_RUN_MS);
  // R8：endTime 也停在第 3 關結束當下，endTime − startTime 要等於時長（不含中場與第 4 關的 30 秒）。
  expect(Math.abs(body.data.endTime - body.data.startTime - stat(body, 'EFT_duration'))).toBeLessThan(1000);
});

test('#10 中場按返回大廳送的第 3 關成績不含中場等待時間', async ({ page }) => {
  const writes = await openSingle(page, { clock: true });
  for (let stage = 1; stage <= 3; stage++) {
    await page.clock.runFor(STAGE_RUN_MS);
    if (stage < 3) await page.click('#stage-continue');
  }
  await expect(page.locator('#mid-break')).toBeVisible();
  // 中場停留 60 秒再回大廳。
  await page.clock.runFor(60_000);
  await page.click('#mid-lobby');
  await expect.poll(() => sessionsOf(writes).length).toBe(1);
  const body = sessionsOf(writes)[0].body;
  expect(stat(body, 'EFT_questionCount')).toBe(15);
  expect(stat(body, 'EFT_duration')).toBeLessThan(3 * STAGE_RUN_MS);
  // R8：endTime 也不含中場的 60 秒。
  expect(Math.abs(body.data.endTime - body.data.startTime - stat(body, 'EFT_duration'))).toBeLessThan(1000);
});

/** 存檔請求先卡住，回傳放行用的函式。 */
async function holdSessionSaves(page) {
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/sessions', async (route) => {
    await released;
    await route.fallback();
  });
  return release;
}

test('R3 確定離開後存檔還在路上：方向鍵與按鈕都不算作答，分數不變', async ({ page }) => {
  const writes = await openSingle(page, { clock: true });
  // 中場先送的第 3 關一直卡著，離開時要等它送完。
  const release = await holdSessionSaves(page);
  await playToMidBreak(page);
  await page.click('#mid-continue');
  // 第 4 關第 1 題：記憶 1 秒後進入作答。
  await page.clock.runFor(1_200);
  await expect(page.locator('[data-ui="feedback"]')).toHaveText('回答剛才位置的泡泡');
  await page.click('#leave-btn');
  await leaveDialog(page).getByRole('button', { name: '離開', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.WebGameRuntime.paused)).toBe(true);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await page.locator('[data-direction="left"]').dispatchEvent('click');
  await expect(page.locator('[data-ui="feedback"]')).toHaveText('回答剛才位置的泡泡');
  await expect(page.locator('[data-ui="score"]')).toHaveText('0 分');
  expect(await page.locator('.answer-panel').getAttribute('data-result')).toBeNull();
  release();
  await page.waitForURL('**/Select/index.html');
  expect(sessionsOf(writes).map((request) => stat(request.body, 'EFT_stage'))).toEqual([3]);
});

// 第 3 關時間到、「時間到！停止作答」還顯示著（約 1.1 秒）就離開：作答已經結束，這三關要存得到。
test('第 3 關顯示「時間到」時離開：照樣送出第 3 關成績', async ({ page }) => {
  const writes = await openSingle(page, { clock: true });
  for (let stage = 1; stage <= 2; stage++) {
    await page.clock.runFor(STAGE_RUN_MS);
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
