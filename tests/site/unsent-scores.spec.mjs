// #125 第 2 項：被後端退回的成績只留在這台電腦的 localStorage（webgame_rejected_*）。
// 選遊戲頁要提醒在場的老師，並能把這些成績下載成檔案。
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, loginAs, recordWrites } from '../support/helpers.mjs';
import { fakeTicket } from '../support/ticket.mjs';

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
// 清除前的確認框：和登出同一個頁內確認框（shared/leave-confirm.js），不是瀏覽器的 confirm。
const confirmBox = (page) => page.getByRole('dialog', { name: '確定要清除嗎？' });

/** 記下瀏覽器原生的 alert／confirm；這頁不該跳出任何一個。 */
function nativeDialogs(page) {
  const messages = [];
  page.on('dialog', (native) => { messages.push(native.message()); native.dismiss(); });
  return messages;
}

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

// 背景回報後端後（#139）暫存會多一個 rejection 欄位；比對下載檔時不看它。
function withoutRejection(scores) {
  return scores.map(({ payload: { rejection, ...payload }, ...entry }) => ({ ...entry, payload }));
}

test('有被退回的成績：只列登入學生自己的（含賽道攔截、雙人的），別的學生的不列；可查看清單並下載檔案', async ({ page }) => {
  await recordWrites(page);
  const eft = score(MINE, '1140908_EFT');
  const dccs = score(MINE, 'lesson_DCCS', { mode: 'double' });
  const theirs = score({ grade: 'G8', caseId: 'OTHER', school: 'TEST' }, '1140908_TGame');
  await openSelectWith(page, STUDENT, { webgame_rejected_1: eft, webgame_rejected_2: dccs, webgame_rejected_3: theirs });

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
  await expect(dialog(page)).not.toContainText('OTHER');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog(page).getByRole('button', { name: '下載檔案' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^unsent-scores-\d{8}-\d{4}\.json$/);
  const file = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
  expect(withoutRejection(file.scores)).toEqual([
    { key: 'webgame_rejected_1', status: 'rejected', payload: eft },
    { key: 'webgame_rejected_2', status: 'rejected', payload: dccs },
  ]);
  expect(JSON.stringify(file)).not.toContain('token');
  // 下載不刪資料：檔案沒交出去之前，這台電腦上還要留著。別人的也還在，只是這位學生看不到。
  expect(await page.evaluate(() => window.WebGameOutbox.listAllRejected().length)).toBe(3);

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
    webgame_pending_4: dccs,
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
  expect(withoutRejection(file.scores)).toEqual([
    { key: 'webgame_rejected_1', status: 'rejected', payload: rejected },
    { key: 'webgame_pending_2', status: 'pending', payload: theirs },
    { key: 'webgame_pending_4', status: 'pending', payload: dccs },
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

// #175：拿不到成績票的待送成績，補送一定被退回（補送不拿票），不能說會補送。
test('沒有成績票的待送成績：不標「待補送」，標明沒有成績票', async ({ page }) => {
  await recordWrites(page);
  const { ticket, ...bare } = score(OTHER, '1140908_EFT');
  await openSelectWith(page, STUDENT, { webgame_pending_1: bare });
  await expect(notice(page)).toContainText('這台電腦有 1 筆成績沒有存進系統');
  await notice(page).getByRole('button', { name: '查看' }).click();
  const item = dialog(page).locator('li');
  await expect(item).toHaveCount(1);
  await expect(item).not.toContainText('待補送');
  await expect(item).toContainText('沒有成績票');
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


// ---------------------------------------------------------------------------
// #139：被退回的成績回報後端（老師平台看得到），老師處理完可以在這台電腦清掉。
// ---------------------------------------------------------------------------

const reports = (writes) => writes.filter((write) => /\/api\/sessions\/rejections$/.test(write.url));

test('被退回的成績回報後端：只回報本人的、帶退回原因，不帶成績票；回報過的不再送', async ({ page }) => {
  const writes = await recordWrites(page);
  const mine = { ...score(MINE, '1140908_EFT'), rejection: { status: 400, reason: '缺少成績票', at: 1 } };
  const theirs = score(OTHER, '1140908_TGame');
  await openSelectWith(page, STUDENT, { webgame_rejected_1: mine, webgame_rejected_2: theirs });

  await expect.poll(() => reports(writes).length).toBe(1);
  const [report] = reports(writes);
  expect(report.headers.authorization).toMatch(/^Bearer student-token(\.|$)/);
  expect(report.body).toEqual({
    lessonId: '1140908_EFT', submissionId: '1140908_EFT-play', mode: 'single', currentDay: 3, stage: 3,
    endTime: 1765000060000, status: 400, reason: '缺少成績票',
  });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('webgame_rejected_1')).rejection.reported)).toBe(true);

  await page.reload();
  await expect.poll(() => page.evaluate(() => !!window.WebGameOutbox)).toBe(true);
  await page.evaluate(() => window.WebGameOutbox.flush());
  await page.evaluate(() => window.WebGameOutbox.reportRejected());
  expect(reports(writes)).toHaveLength(1);
});

test('載入時補送被退回：記下後端的原因並回報', async ({ page }) => {
  const writes = await recordWrites(page);
  await page.route('**/api/sessions', (route) => route.fulfill({
    status: 409, contentType: 'application/json', body: '{"detail":"這一天這款遊戲的場次已達上限"}',
  }));
  await openSelectWith(page, STUDENT, { webgame_pending_1: score(MINE, '1140908_IM') });
  await expect.poll(() => reports(writes).length).toBe(1);
  expect(reports(writes)[0].body).toMatchObject({ lessonId: '1140908_IM', status: 409, reason: '這一天這款遊戲的場次已達上限' });
});

test('清除被退回的成績：確認後只刪本人被退回的，待補送與別人的留著；取消就不刪', async ({ page }) => {
  await recordWrites(page);
  const native = nativeDialogs(page);
  const mine = score(MINE, '1140908_EFT');
  const theirs = score(OTHER, '1140908_TGame');
  const waiting = score(OTHER, '1140908_IM');
  await openSelectWith(page, STUDENT, { webgame_rejected_1: mine, webgame_rejected_2: theirs, webgame_pending_3: waiting });

  await expect(notice(page)).toContainText('這台電腦有 2 筆成績');
  await notice(page).getByRole('button', { name: '查看' }).click();
  const clear = dialog(page).getByRole('button', { name: '清除被退回的成績' });
  await expect(clear).toBeVisible();

  await clear.click();
  await expect(confirmBox(page)).toContainText('1 筆被退回的成績');
  await confirmBox(page).getByRole('button', { name: '取消' }).click();
  await expect(confirmBox(page)).toHaveCount(0);
  await expect(clear).toBeFocused();
  expect(await page.evaluate(() => window.WebGameOutbox.listAllRejected().length)).toBe(2);

  // Esc 也等於取消，而且不會連帶關掉後面的清單。
  await clear.click();
  await expect(confirmBox(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmBox(page)).toHaveCount(0);
  await expect(dialog(page)).toBeVisible();
  expect(await page.evaluate(() => window.WebGameOutbox.listAllRejected().length)).toBe(2);

  await clear.click();
  await confirmBox(page).getByRole('button', { name: '清除' }).click();
  await expect(dialog(page).locator('li')).toHaveCount(1);
  await expect(dialog(page).locator('li')).toContainText('待補送');
  await expect(clear).toBeHidden();
  await expect(notice(page)).toContainText('這台電腦有 1 筆成績');
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => /^webgame_(rejected|pending)_/.test(key)).sort()))
    .toEqual(['webgame_pending_3', 'webgame_rejected_2']);
  // 清除完確認框關掉，焦點回到清單的關閉鈕（清單還有待補送的那筆）。
  await expect(confirmBox(page)).toHaveCount(0);
  await expect(page.locator('#unsent-close')).toBeFocused();
  expect(native).toEqual([]);
});

test('對話框開著時按 Tab 不會跑到後面的頁面；點過裡面的文字後按 Esc 也能關，關掉後頁面恢復可以操作', async ({ page }) => {
  await recordWrites(page);
  await openSelectWith(page, STUDENT, { webgame_rejected_1: score(MINE, '1140908_EFT') });
  await notice(page).getByRole('button', { name: '查看' }).click();
  for (let presses = 0; presses < 6; presses += 1) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement.closest('#single-stage, #unsent-notice, #logout-btn'))).toBe(false);
  }
  await dialog(page).getByRole('heading').click();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('#unsent-open')).toBeFocused();
  await page.locator('#game-list [data-select-game]').first().click();
  await page.click('#enter-btn');
  await expect(page).toHaveURL(/tutorial\.html$/);
});

test('沒有自己的被退回成績時不顯示清除鈕', async ({ page }) => {
  await recordWrites(page);
  await openSelectWith(page, STUDENT, { webgame_rejected_2: score(OTHER, '1140908_TGame'), webgame_pending_3: score(OTHER, '1140908_IM') });
  await notice(page).getByRole('button', { name: '查看' }).click();
  await expect(dialog(page).locator('li')).toHaveCount(1);
  await expect(dialog(page).getByRole('button', { name: '清除被退回的成績' })).toBeHidden();
});

test('雙人：兩位各自的被退回成績都列出，回報各用自己的 token；清除兩位的都刪', async ({ page }) => {
  const writes = await recordWrites(page);
  const partner = { grade: 'G8', caseId: 'S88', school: 'TEST' };
  await openSelectWith(page, DOUBLE, {
    webgame_rejected_1: score(MINE, '1140908_EFT'),
    webgame_rejected_2: score(partner, '1140908_TGame', { mode: 'double' }),
    webgame_rejected_3: score(OTHER, '1140908_DAT'),
  });
  await expect(notice(page)).toContainText('這台電腦有 2 筆成績');
  await expect.poll(() => reports(writes).map((write) => write.headers.authorization.split('.')[0]).sort())
    .toEqual(['Bearer student-token', 'Bearer student2-token']);

  await notice(page).getByRole('button', { name: '查看' }).click();
  await dialog(page).getByRole('button', { name: '清除被退回的成績' }).click();
  await confirmBox(page).getByRole('button', { name: '清除' }).click();
  await expect(notice(page)).toBeHidden();
  expect(await page.evaluate(() => window.WebGameOutbox.listAllRejected().length)).toBe(1);
});

// 提醒固定在畫面下緣。1366×768 的筆電扣掉瀏覽器與工作列，網頁大約只剩 600 多像素高。
for (const { session, name, enters } of [
  { session: STUDENT, name: '單人', enters: ['#enter-btn'] },
  { session: DOUBLE, name: '雙人', enters: ['[data-enter="1"]', '[data-enter="2"]'] },
]) {
  test(`${name}：矮視窗捲到底時，提醒不會蓋住 ENTER`, async ({ page }) => {
    await recordWrites(page);
    await page.setViewportSize({ width: 1366, height: 600 });
    await openSelectWith(page, session, { webgame_rejected_1: score(MINE, '1140908_EFT') });
    await expect(notice(page)).toBeVisible();
    for (const enter of enters) {
      const gap = await page.evaluate((selector) => {
        const button = document.querySelector(selector);
        const stage = button.closest('.stage');
        stage.scrollTop = stage.scrollHeight;
        return document.getElementById('unsent-notice').getBoundingClientRect().top - button.getBoundingClientRect().bottom;
      }, enter);
      expect(gap).toBeGreaterThanOrEqual(0);
    }
  });
}
