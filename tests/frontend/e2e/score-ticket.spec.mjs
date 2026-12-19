// 成績開局票（#147）：別人在這台電腦埋的待送成績送不進去；同一位學生改天在這台電腦登入，補送照常。
// 假後端（server.mjs、recordWrites）只收本人這一局的票（fake-ticket.mjs）。
import { test, expect } from '@playwright/test';
import { STUDENT, loginAs, recordWrites, waitForPageScripts } from './helpers.mjs';
import { fakeTicket } from '../fake-ticket.mjs';

const MINE = { grade: 'G9', caseId: 'S99', school: 'TEST' };
// 另一位學生（server.mjs 的 alternate-token：G8／S77／T2）。
const ALTERNATE = {
  user_role: 'student', login_role: 'student', game_mode: 'single',
  token: 'alternate-token', student1_token: 'alternate-token', student1_key: 'G8_S77',
  student1_case: 'S77', student1_grade: 'G8', student1_school: 'T2', student1_day: '2',
  grade: 'G8', caseId: 'S77', school: 'T2', current_day: '2', currentDay: '2',
};

const sessionsOf = (writes) => writes.filter((request) => /\/api\/sessions$/.test(request.url));
const stored = (page, prefix) => page.evaluate((keyPrefix) => Object.keys(localStorage)
  .filter((key) => key.startsWith(keyPrefix)).sort().map((key) => JSON.parse(localStorage.getItem(key))), prefix);
const failedDialog = (page) => page.getByRole('alertdialog', { name: '成績還沒存好' });

function score(lessonId, submissionId, extra = {}) {
  return {
    lessonId,
    data: {
      ...MINE, currentDay: 3, startTime: 1765000000000, endTime: 1765000060000, mode: 'single', submissionId,
      stats: [{ apiname: 'EFT_stage', value: 3 }],
    },
    ...extra,
  };
}

/** 以 session 登入，把 entries（key → 成績）放進 localStorage，開選遊戲頁並等載入時的補送結束。 */
async function openSelectWith(page, session, entries) {
  await loginAs(page, session);
  await page.evaluate((items) => {
    localStorage.clear();
    Object.entries(items).forEach(([key, payload]) => localStorage.setItem(key, JSON.stringify(payload)));
  }, entries);
  await page.goto('Select/index.html');
  await waitForPageScripts(page);
  await page.evaluate(() => window.WebGameOutbox.flush());
}

test('替別的學生埋沒有票的待送成績：那位學生登入後補送被退回，列在被退回', async ({ page }) => {
  const writes = await recordWrites(page);
  await openSelectWith(page, STUDENT, {
    webgame_pending_1: score('1140908_EFT', crypto.randomUUID()),
    dccs_pending_1: score('lesson_DCCS', crypto.randomUUID()),
  });
  await expect.poll(() => sessionsOf(writes).length).toBe(2);
  await expect.poll(() => stored(page, 'webgame_rejected_')).toHaveLength(1);
  await expect.poll(() => stored(page, 'dccs_rejected_')).toHaveLength(1);
  expect(await stored(page, 'webgame_pending_')).toEqual([]);
  expect(await stored(page, 'dccs_pending_')).toEqual([]);
  await expect(page.locator('#unsent-notice')).toContainText('這台電腦有 2 筆成績沒有存進系統，請告訴老師。');
  expect(sessionsOf(writes)).toHaveLength(2);
});

test('抄來的票換一局不能用', async ({ page }) => {
  const writes = await recordWrites(page);
  const copiedFrom = crypto.randomUUID();
  const forged = score('1140908_EFT', crypto.randomUUID(), { ticket: fakeTicket(MINE, 'EFT', copiedFrom) });
  await openSelectWith(page, STUDENT, { webgame_pending_1: forged });
  await expect.poll(() => sessionsOf(writes).length).toBe(1);
  // 被退回時多記一個 rejection（狀態碼與原因，#139），其餘是原本那筆。
  await expect.poll(async () => (await stored(page, 'webgame_rejected_')).map(({ rejection, ...payload }) => payload))
    .toEqual([forged]);
  const [{ rejection }] = await stored(page, 'webgame_rejected_');
  expect(rejection.status).toBe(400);
  expect(await stored(page, 'webgame_pending_')).toEqual([]);
});

/** 漂浮泡泡單人打到中場（第 3 關存檔）。要先 loginAs。afterStart：開局（第 1 關出現泡泡）之後要做的事。 */
async function playEftToMidBreak(page, { afterStart } = {}) {
  await page.clock.install();
  await page.goto('EFT_single/EFT_single.html');
  await waitForPageScripts(page);
  await expect(page.locator('#bubble-field .bubble')).toHaveCount(3);
  if (afterStart) await afterStart();
  await runEftToMidBreak(page);
}

/** 從第 1 關開始打到中場（第 3 關存檔）。 */
async function runEftToMidBreak(page) {
  for (let stage = 1; stage <= 2; stage++) {
    await page.clock.runFor(65_000);
    await page.click('.shared-stage-clear-btn');
  }
  // 第 3 關（60 秒）一結束就存檔，存檔等票（3 秒）用的也是這個假時鐘：一次快轉過頭，
  // 票還沒從網路回來就被判成逾時。快轉到快結束，再每次 1 秒，看到中場畫面就停，之後時間照真實速度走。
  const midBreak = page.locator('#mid-break-modal');
  await page.clock.runFor(55_000);
  for (let step = 0; step < 15 && !(await midBreak.isVisible()); step++) await page.clock.runFor(1_000);
  await expect(midBreak).toBeVisible();
}

test('漂浮泡泡：存檔時網路斷掉，別人登入不送，本人再登入補送成功', async ({ page }) => {
  const writes = await recordWrites(page);
  let offline = true;
  const attempts = [];
  await page.route('**/api/sessions', (route) => {
    if (!offline) return route.fallback();
    attempts.push(route.request().postDataJSON());
    return route.abort();
  });
  await loginAs(page, STUDENT);
  await page.evaluate(() => localStorage.clear());
  await playEftToMidBreak(page);
  await expect.poll(() => attempts.length).toBe(1);
  await expect.poll(async () => (await stored(page, 'webgame_pending_')).length).toBe(1);
  const [kept] = await stored(page, 'webgame_pending_');
  const { submissionId } = kept.data;
  expect(kept.ticket).toBe(fakeTicket(MINE, 'EFT', submissionId));
  expect(attempts[0].ticket).toBe(kept.ticket);

  await page.click('#btn-lobby');
  await failedDialog(page).getByRole('button', { name: '先離開，之後補送', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  expect(sessionsOf(writes)).toHaveLength(0);

  // 網路恢復。別的學生在這台電腦登入：不會用他的登入送這筆。
  offline = false;
  await loginAs(page, ALTERNATE);
  await page.goto('Select/index.html');
  await waitForPageScripts(page);
  await page.evaluate(() => window.WebGameOutbox.flush());
  expect(sessionsOf(writes)).toHaveLength(0);
  expect((await stored(page, 'webgame_pending_')).map((entry) => entry.data.submissionId)).toEqual([submissionId]);

  // 本人改天再登入：補送他自己的暫存，帶的是開局拿的那張票。
  await loginAs(page, STUDENT);
  await page.goto('Select/index.html');
  await waitForPageScripts(page);
  await expect.poll(() => sessionsOf(writes).length).toBe(1);
  const sent = sessionsOf(writes)[0];
  expect(sent.body.data.submissionId).toBe(submissionId);
  expect(sent.body.ticket).toBe(fakeTicket(MINE, 'EFT', submissionId));
  expect(sent.headers.authorization).toMatch(/^Bearer student-token\./);
  await expect.poll(() => stored(page, 'webgame_pending_')).toEqual([]);
  expect(await stored(page, 'webgame_rejected_')).toEqual([]);
});

test('開局拿票失敗、存檔時網路恢復：存檔時補拿到票並送成功', async ({ page }) => {
  const writes = await recordWrites(page);
  const ticketRequests = [];
  // 頁面載入時的預拿（#175）與開局那次都失敗；開局之後才恢復。
  let ticketsDown = true;
  await page.route('**/api/sessions/ticket', (route) => {
    ticketRequests.push(route.request().postDataJSON());
    if (ticketsDown) return route.abort();
    // 存檔時的票晚一點才回來（仍在 3 秒內）：等票不能被快轉的遊戲時鐘提早判成逾時。
    return new Promise((resolve) => setTimeout(resolve, 500)).then(() => route.fallback());
  });
  await loginAs(page, STUDENT);
  await page.evaluate(() => localStorage.clear());
  await playEftToMidBreak(page, { afterStart: () => { ticketsDown = false; } });
  await expect.poll(() => sessionsOf(writes).length).toBe(1);
  const sent = sessionsOf(writes)[0].body;
  expect(sent.ticket).toBe(fakeTicket(MINE, 'EFT', sent.data.submissionId));
  const forThisPlay = ticketRequests.filter((request) => request.submissionId === sent.data.submissionId);
  expect(forThisPlay.length).toBeGreaterThanOrEqual(2);
  expect(ticketRequests.at(-1).submissionId).toBe(sent.data.submissionId);
  await expect.poll(() => stored(page, 'webgame_pending_')).toEqual([]);
  expect(await stored(page, 'webgame_rejected_')).toEqual([]);
});

/**
 * 拿票與送成績的網路開關：network.offline 時兩者都立刻失敗（斷線）。要在 recordWrites 之後呼叫。
 * network.tickets：依序記下每次拿票的 submissionId。
 */
async function controlNetwork(page, offline) {
  const network = { offline, tickets: [] };
  await page.route('**/api/sessions/ticket', (route) => {
    network.tickets.push(route.request().postDataJSON().submissionId);
    return network.offline ? route.abort() : route.fallback();
  });
  await page.route('**/api/sessions', (route) => (network.offline ? route.abort() : route.fallback()));
  return network;
}

/** 目前這一頁的 navigator.onLine 改說斷線（Wi-Fi 斷掉時瀏覽器知道）。換頁就失效。 */
const reportOffline = (page) => page.evaluate(() => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }));

// #175：教室 Wi-Fi 斷了，學生按「再玩一次」開新的一局。頁面載入時預拿的票讓這一局也有票，
// 照畫面「先離開，之後補送」，網路回來後補送得進去，不會被退回。
// 網路通時開的局不用預拿的票，當場拿：票的簽發時間是開局時間（ticket_issued_at，#140）。
test('斷線後才開的局（再玩一次）：用頁面載入時預拿的票，照畫面先離開，網路回來後補送成功', async ({ page }) => {
  const writes = await recordWrites(page);
  const network = await controlNetwork(page, false);
  await loginAs(page, STUDENT);
  await page.evaluate(() => localStorage.clear());
  await playEftToMidBreak(page);
  await page.click('#btn-continue');
  for (let stage = 4; stage <= 6; stage++) {
    await page.clock.runFor(65_000);
    if (stage !== 6) await page.click('.shared-stage-clear-btn');
  }
  await expect(page.locator('#results')).toBeVisible();
  await expect.poll(() => sessionsOf(writes).length).toBe(2);
  const firstPlay = sessionsOf(writes)[0].body.data.submissionId;
  // 頁面載入時先預拿兩局（最先的兩次拿票）；網路通時開的第一局不用它們。
  const prefetched = network.tickets.slice(0, 2);
  expect(prefetched).not.toContain(firstPlay);

  network.offline = true;
  await reportOffline(page);
  await page.click('#restart');
  await expect(page.locator('#results')).toBeHidden();
  await expect(page.locator('#bubble-field .bubble')).toHaveCount(3);
  await runEftToMidBreak(page);
  await expect.poll(async () => (await stored(page, 'webgame_pending_')).length).toBe(1);
  const [kept] = await stored(page, 'webgame_pending_');
  const { submissionId } = kept.data;
  expect(submissionId).not.toBe(firstPlay);
  expect(prefetched).toContain(submissionId);
  expect(kept.ticket).toBe(fakeTicket(MINE, 'EFT', submissionId));

  await page.click('#btn-lobby');
  await failedDialog(page).getByRole('button', { name: '先離開，之後補送', exact: true }).click();
  await page.waitForURL('**/Select/index.html');

  // 網路回來，學生再進選遊戲頁：補送帶的是預拿的那張票，後端收下。
  network.offline = false;
  await page.goto('Select/index.html');
  await waitForPageScripts(page);
  await expect.poll(() => sessionsOf(writes).length).toBe(3);
  const resent = sessionsOf(writes)[2].body;
  expect(resent.data.submissionId).toBe(submissionId);
  expect(resent.ticket).toBe(fakeTicket(MINE, 'EFT', submissionId));
  await expect.poll(() => stored(page, 'webgame_pending_')).toEqual([]);
  expect(await stored(page, 'webgame_rejected_')).toEqual([]);
});

// #175：從頁面載入起就拿不到票（預拿、開局、存檔時都斷線）：這筆之後補送一定被退回，畫面不能說會補送。
// 學生留在畫面上，網路回來時背景補拿到票，補進留底，按「再試一次」就送得進去。
test('拿不到票時：離開詢問不說之後補送；網路回來後背景補拿到票，再試一次送得進去', async ({ page }) => {
  const writes = await recordWrites(page);
  const network = await controlNetwork(page, true);
  await loginAs(page, STUDENT);
  await page.evaluate(() => localStorage.clear());
  await playEftToMidBreak(page);
  await expect.poll(async () => (await stored(page, 'webgame_pending_')).length).toBe(1);
  const [kept] = await stored(page, 'webgame_pending_');
  expect(kept.ticket).toBeUndefined();

  await page.click('#btn-lobby');
  const dialog = failedDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: '先離開，之後補送', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '先離開', exact: true })).toBeVisible();
  await expect(dialog).not.toContainText('補送');
  await expect(dialog).toContainText('請告訴老師');

  network.offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const ticket = fakeTicket(MINE, 'EFT', kept.data.submissionId);
  await expect.poll(async () => (await stored(page, 'webgame_pending_'))[0]?.ticket).toBe(ticket);
  expect(sessionsOf(writes)).toHaveLength(0);

  await dialog.getByRole('button', { name: '再試一次', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  expect(sessionsOf(writes).map((write) => write.body.ticket)).toContain(ticket);
  await expect.poll(() => stored(page, 'webgame_pending_')).toEqual([]);
  expect(await stored(page, 'webgame_rejected_')).toEqual([]);
});
