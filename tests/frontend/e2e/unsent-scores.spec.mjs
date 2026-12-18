// #125 第 2 項：被後端退回的成績只留在這台電腦的 localStorage（webgame_rejected_*、dccs_rejected_*）。
// 選遊戲頁要提醒在場的老師，並能把這些成績下載成檔案。
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, loginAs, recordWrites } from './helpers.mjs';

const MINE = { grade: 'G9', caseId: 'S99', school: 'TEST' };
function score(student, lessonId, extra = {}) {
  return {
    lessonId,
    data: {
      ...student, currentDay: 3, startTime: 1765000000000, endTime: 1765000060000, mode: 'single', submissionId: `${lessonId}-play`,
      stats: [{ apiname: 'EFT_stage', value: 3 }], ...extra,
    },
  };
}

const notice = (page) => page.locator('#unsent-notice');
const dialog = (page) => page.getByRole('dialog', { name: '沒有存進系統的成績' });

async function openSelectWith(page, session, items) {
  await loginAs(page, session);
  await page.evaluate((entries) => {
    localStorage.clear();
    Object.entries(entries).forEach(([key, payload]) => localStorage.setItem(key, JSON.stringify(payload)));
  }, items);
  await page.goto('Select/index.html');
  await expect.poll(() => page.evaluate(() => !!window.WebGameOutbox)).toBe(true);
  await page.evaluate(() => window.WebGameOutbox.flush());
}

test('沒有被退回的成績時不顯示提醒', async ({ page }) => {
  await recordWrites(page);
  await openSelectWith(page, STUDENT, {});
  await expect(page.locator('#game-list .game-card, #game-list button').first()).toBeVisible();
  await expect(notice(page)).toBeHidden();
});

test('有被退回的成績：顯示筆數，別的學生與賽道攔截的也算；可查看清單並下載檔案', async ({ page }) => {
  await recordWrites(page);
  const eft = score(MINE, '1140908_EFT');
  const dccs = score({ grade: 'G8', caseId: 'OTHER', school: 'TEST' }, 'lesson_DCCS', { mode: 'double' });
  await openSelectWith(page, STUDENT, { webgame_rejected_1: eft, dccs_rejected_2: dccs });

  await expect(notice(page)).toBeVisible();
  await expect(notice(page)).toContainText('這台電腦有 2 筆成績沒有存進系統，請告訴老師。');

  await notice(page).getByRole('button', { name: '查看' }).click();
  await expect(dialog(page)).toBeVisible();
  const items = dialog(page).locator('li');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('漂浮泡泡（單人）');
  await expect(items.nth(0)).toContainText('TEST G9 S99');
  await expect(items.nth(0)).toContainText('第 3 天');
  await expect(items.nth(1)).toContainText('賽道攔截（雙人）');
  await expect(items.nth(1)).toContainText('OTHER');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog(page).getByRole('button', { name: '下載檔案' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^unsent-scores-\d{8}-\d{4}\.json$/);
  const file = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
  expect(file.scores).toEqual([{ key: 'webgame_rejected_1', payload: eft }, { key: 'dccs_rejected_2', payload: dccs }]);
  expect(JSON.stringify(file)).not.toContain('token');
  // 下載不刪資料：檔案沒交出去之前，這台電腦上還要留著。
  expect(await page.evaluate(() => window.WebGameOutbox.listAllRejected().length)).toBe(2);

  await dialog(page).getByRole('button', { name: '關閉' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(notice(page)).toBeVisible();
});

test('載入時補送被 422 退回：補送完提醒就出現', async ({ page }) => {
  await recordWrites(page);
  await page.route('**/api/sessions', (route) => route.fulfill({
    status: 422, contentType: 'application/json', body: '{"detail":"數值超出範圍"}',
  }));
  await openSelectWith(page, STUDENT, { webgame_pending_1: score(MINE, '1140908_IM') });
  await expect(notice(page)).toContainText('這台電腦有 1 筆成績');
  await notice(page).getByRole('button', { name: '查看' }).click();
  await expect(dialog(page).locator('li')).toContainText('指令出擊（單人）');
});

test('雙人選遊戲頁也顯示提醒', async ({ page }) => {
  await recordWrites(page);
  await openSelectWith(page, DOUBLE, { webgame_rejected_1: score(MINE, '1140908_TGame') });
  await expect(notice(page)).toContainText('這台電腦有 1 筆成績');
});
