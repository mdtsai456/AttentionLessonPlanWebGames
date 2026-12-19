// #125 第 2 項：被後端退回的成績只留在這台電腦的 localStorage（webgame_rejected_*、dccs_rejected_*）。
// 選遊戲頁要提醒在場的老師，並能把這些成績下載成檔案。
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, loginAs, recordWrites } from './helpers.mjs';
import { fakeTicket } from '../fake-ticket.mjs';

const MINE = { grade: 'G9', caseId: 'S99', school: 'TEST' };
// 代表真玩過的暫存：帶本人這一局的成績開局票（#147），補送時後端才收。
function score(student, lessonId, extra = {}) {
  const data = {
    ...student, currentDay: 3, startTime: 1765000000000, endTime: 1765000060000, mode: 'single', submissionId: `${lessonId}-play`,
    stats: [{ apiname: 'EFT_stage', value: 3 }], ...extra,
  };
  return { lessonId, data, ticket: fakeTicket(data, lessonId.split('_').pop(), data.submissionId) };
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
  expect(file.scores).toEqual([
    { key: 'webgame_rejected_1', status: 'rejected', payload: eft },
    { key: 'dccs_rejected_2', status: 'rejected', payload: dccs },
  ]);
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

// ---------------------------------------------------------------------------
// #146：還沒送出的成績只會在同一位學生回到同一台電腦時補送。用這台電腦的人與老師要看得到。
// ---------------------------------------------------------------------------

const OTHER = { grade: 'G8', caseId: 'OTHER', school: 'TEST' };

test('待送成績也列出：別的學生、雙人、賽道攔截的都算，標成「待補送」並可下載；自己的補送成功就不列', async ({ page }) => {
  const writes = await recordWrites(page);
  const rejected = score(MINE, '1140908_EFT');
  const theirs = score(OTHER, '1140908_TGame');
  const mine = score(MINE, '1140908_IM');
  const dccs = score(OTHER, 'lesson_DCCS', { mode: 'double' });
  await openSelectWith(page, STUDENT, {
    webgame_rejected_1: rejected,
    webgame_pending_2: theirs,
    webgame_pending_3: mine,
    dccs_pending_4: dccs,
  });
  // 自己的那筆在載入時補送成功，別人的不會用這個登入送。
  expect(writes.filter((write) => /\/api\/sessions$/.test(write.url)).map((write) => write.body.data.caseId)).toEqual(['S99']);

  await expect(notice(page)).toContainText('這台電腦有 3 筆成績沒有存進系統，請告訴老師。');
  await notice(page).getByRole('button', { name: '查看' }).click();
  await expect(dialog(page)).toContainText('下次在這台電腦登入時');
  const items = dialog(page).locator('li');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('被退回');
  await expect(items.nth(0)).toContainText('漂浮泡泡（單人）');
  await expect(items.nth(1)).toContainText('待補送');
  await expect(items.nth(1)).toContainText('勇闖迷宮（單人）');
  await expect(items.nth(1)).toContainText('TEST G8 OTHER');
  await expect(items.nth(2)).toContainText('待補送');
  await expect(items.nth(2)).toContainText('賽道攔截（雙人）');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog(page).getByRole('button', { name: '下載檔案' }).click(),
  ]);
  const file = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
  expect(file.scores).toEqual([
    { key: 'webgame_rejected_1', status: 'rejected', payload: rejected },
    { key: 'webgame_pending_2', status: 'pending', payload: theirs },
    { key: 'dccs_pending_4', status: 'pending', payload: dccs },
  ]);
  // 下載不刪資料：還要留著等那位學生回來補送。
  expect(await page.evaluate(() => window.WebGameOutbox.listAllPending().length)).toBe(2);
});

test('自己的待送成績補送失敗：列成「待補送」', async ({ page }) => {
  await recordWrites(page);
  await page.route('**/api/sessions', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
  await openSelectWith(page, STUDENT, { webgame_pending_1: score(MINE, '1140908_EFT') });
  await expect(notice(page)).toContainText('這台電腦有 1 筆成績沒有存進系統');
  await notice(page).getByRole('button', { name: '查看' }).click();
  await expect(dialog(page).locator('li')).toContainText('待補送');
});

test('別的分頁正在送的成績（一分鐘內的送出標記）不列；載入時的補送結束前也不列', async ({ page }) => {
  await recordWrites(page);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/sessions', async (route) => {
    await held;
    await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
  });
  await loginAs(page, STUDENT);
  await page.evaluate((entries) => {
    localStorage.clear();
    localStorage.setItem('webgame_pending_1', JSON.stringify(entries.sending));
    localStorage.setItem('webgame_sending_webgame_pending_1', String(Date.now()));
    localStorage.setItem('webgame_pending_2', JSON.stringify(entries.mine));
  }, { sending: score(OTHER, '1140908_EFT'), mine: score(MINE, '1140908_IM') });
  await page.goto('Select/index.html');
  await expect.poll(() => page.evaluate(() => !!window.WebGameOutbox)).toBe(true);
  // 自己那筆正在補送：還不知道送不送得出去，先不列。
  await page.waitForTimeout(500);
  await expect(notice(page)).toBeHidden();

  release();
  await expect(notice(page)).toContainText('這台電腦有 1 筆成績沒有存進系統');
  await notice(page).getByRole('button', { name: '查看' }).click();
  await expect(dialog(page).locator('li')).toHaveCount(1);
  await expect(dialog(page).locator('li')).toContainText('指令出擊（單人）');
});

test('別的分頁留下或送出成績時，提醒跟著更新', async ({ page, context }) => {
  await recordWrites(page);
  await openSelectWith(page, STUDENT, {});
  await expect(notice(page)).toBeHidden();
  const other = await context.newPage();
  await other.goto('Home/index.html');
  await other.evaluate((payload) => localStorage.setItem('webgame_pending_9', JSON.stringify(payload)), score(OTHER, '1140908_EFT'));
  await expect(notice(page)).toContainText('這台電腦有 1 筆成績沒有存進系統');
  await other.evaluate(() => localStorage.removeItem('webgame_pending_9'));
  await expect(notice(page)).toBeHidden();
});
