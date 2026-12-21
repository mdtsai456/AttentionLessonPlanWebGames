// #125 第 3 項：動物追擊令、漂浮泡泡、指令出擊、勇闖迷宮送不出去的成績留在 localStorage，
// 下次載入頁面時替同一位登入學生補送（shared/score-outbox.js）。
/* global saveBoth, session -- TGame/double.js 的頂層函式與變數，在 page.evaluate 裡讀 */
/* global playId -- DAT／TGame／IM 頁面的頂層變數，在 page.waitForFunction 裡讀 */
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, loginAs, recordWrites, saveFailedDialog as failedDialog } from '../support/helpers.mjs';
import { fakeTicket } from '../support/ticket.mjs';

const sessionsOf = (writes) => writes.filter((request) => /\/api\/sessions$/.test(request.url));
const stat = (body, name) => body.data.stats.find((item) => item.apiname.endsWith(`_${name}`))?.value;

const MINE = { grade: 'G9', caseId: 'S99', school: 'TEST' };
// 代表真玩過的暫存：帶本人這一局的成績開局票（#147），補送時後端才收。
function score(student, submissionId, extra = {}) {
  const data = {
    ...student, currentDay: 3, startTime: 1765000000000, endTime: 1765000060000, mode: 'single', submissionId,
    stats: [{ apiname: 'EFT_stage', value: 3 }], ...extra,
  };
  return { lessonId: '1140908_EFT', data, ticket: fakeTicket(data, 'EFT', data.submissionId) };
}

const stored = (page, prefix) => page.evaluate((keyPrefix) => Object.keys(localStorage)
  .filter((key) => key.startsWith(keyPrefix)).sort().map((key) => JSON.parse(localStorage.getItem(key))), prefix);
const pending = (page) => stored(page, 'webgame_pending_');
const rejected = (page) => stored(page, 'webgame_rejected_');

/** 登入後先把待送成績放進 localStorage，再開選遊戲頁（載入時自動補送）。 */
async function openSelectWith(page, session, entries) {
  await loginAs(page, session);
  await page.evaluate((items) => {
    localStorage.clear();
    items.forEach((payload, index) => localStorage.setItem(`webgame_pending_${index + 1}`, JSON.stringify(payload)));
  }, entries);
  await page.goto('Select/index.html');
  await expect.poll(() => page.evaluate(() => !!window.WebGameOutbox)).toBe(true);
  await page.evaluate(() => window.WebGameOutbox.flush());
}

test('選遊戲頁載入時補送自己的成績，別的學生的留著不送', async ({ page }) => {
  const writes = await recordWrites(page);
  const other = score({ ...MINE, caseId: 'OTHER' }, 'other-play');
  await openSelectWith(page, STUDENT, [other, score(MINE, 'my-play')]);
  const sent = sessionsOf(writes);
  expect(sent).toHaveLength(1);
  expect(sent[0].body.data.submissionId).toBe('my-play');
  expect(sent[0].headers.authorization).toMatch(/^Bearer student-token\./);
  expect(await pending(page)).toEqual([other]);
});

test('被後端永久拒絕的成績移到 rejected，後面的照常補送', async ({ page }) => {
  const writes = await recordWrites(page);
  await page.route('**/api/sessions', (route) => (route.request().postDataJSON().data.submissionId === 'bad-play'
    ? route.fulfill({ status: 422, contentType: 'application/json', body: '{"detail":"數值超出範圍"}' })
    : route.fallback()));
  await openSelectWith(page, STUDENT, [score(MINE, 'bad-play'), score(MINE, 'good-play')]);
  expect(sessionsOf(writes).map((request) => request.body.data.submissionId)).toEqual(['good-play']);
  expect(await pending(page)).toEqual([]);
  expect((await rejected(page)).map((payload) => payload.data.submissionId)).toEqual(['bad-play']);
});

test('雙人成績：單人登入不送，下次雙人登入才送並帶搭檔的 token', async ({ page }) => {
  const writes = await recordWrites(page);
  const double = score(MINE, 'double-play', { mode: 'double' });
  await openSelectWith(page, STUDENT, [double]);
  expect(sessionsOf(writes)).toHaveLength(0);
  expect(await pending(page)).toEqual([double]);

  await loginAs(page, DOUBLE);
  await page.goto('Select/index.html');
  await expect.poll(() => sessionsOf(writes).length).toBe(1);
  const sent = sessionsOf(writes)[0];
  expect(sent.body.data.submissionId).toBe('double-play');
  expect(sent.headers.authorization).toMatch(/^Bearer student-token\./);
  expect(sent.headers['x-partner-authorization']).toMatch(/^Bearer student2-token\./);
  await expect.poll(() => pending(page)).toEqual([]);
});

test('漂浮泡泡：存檔失敗後離開，成績留著；之後載入頁面補送同一個 submissionId', async ({ page }) => {
  const writes = await recordWrites(page);
  let failing = true;
  const attempts = [];
  await page.route('**/api/sessions', (route) => {
    if (!failing) return route.fallback();
    attempts.push(route.request().postDataJSON());
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"測試失敗"}' });
  });
  await loginAs(page, STUDENT);
  await page.evaluate(() => localStorage.clear());
  await page.clock.install();
  await page.goto('EFT/single.html');
  await expect(page.locator('#bubble-field .bubble')).toHaveCount(3);
  for (let stage = 1; stage <= 3; stage++) {
    await page.clock.runFor(65_000);
    if (stage !== 3) await page.click('.shared-stage-clear-btn');
  }
  await expect(page.locator('#mid-break-modal')).toBeVisible();
  await expect.poll(() => attempts.length).toBe(1);
  // 還沒按離開就已經留底：這時直接關掉分頁也不會丟。
  await expect.poll(async () => (await pending(page)).length).toBe(1);

  await page.click('#btn-lobby');
  await expect(failedDialog(page)).toBeVisible();
  await expect(failedDialog(page)).toContainText('成績已經先留在這台電腦，下次在這台電腦登入時補送。');
  await failedDialog(page).getByRole('button', { name: '先離開，之後補送', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  expect(sessionsOf(writes)).toHaveLength(0);
  const kept = await pending(page);
  expect(kept).toHaveLength(1);
  expect(kept[0].data.submissionId).toBe(attempts[0].data.submissionId);
  expect(JSON.stringify(kept)).not.toContain('token');

  // 後端恢復後重新載入：自動補送，暫存清掉。
  failing = false;
  await page.reload();
  await expect.poll(() => sessionsOf(writes).length).toBe(1);
  const sent = sessionsOf(writes)[0].body;
  expect(sent.data.submissionId).toBe(attempts[0].data.submissionId);
  expect(stat(sent, 'stage')).toBe(3);
  await expect.poll(() => pending(page)).toEqual([]);
});

// 各遊戲的存檔函式都要經過 WebGameOutbox：直接呼叫存檔函式，後端回 500 就要留底。
// ready：存檔函式已經掛上；started：這一局開始後才有 submissionId，等開局再存。
// DAT／TGame／IM 的 submissionId 是頂層的 playId，開局才產生；沒等的話偶爾會在開局前就存，送出空的 submissionId。
// 兩者都寫成函式：給 waitForFunction 字串時，每次重試都要 eval，頁面的 CSP 會擋下（tests/README.md）。
const PLAY_ID_SET = () => typeof playId !== 'undefined' && playId !== '';
const GAMES = [
  { name: 'DAT_single', page: 'DAT/single.html', save: 'window.saveGameDataToBackend', ready: () => typeof window.saveGameDataToBackend === 'function', started: PLAY_ID_SET, session: STUDENT, count: 1 },
  { name: 'EFT_single', page: 'EFT/single.html', save: 'window.EFTSingle?.saveGameDataToBackend', ready: () => typeof window.EFTSingle?.saveGameDataToBackend === 'function', started: () => document.querySelectorAll('#bubble-field .bubble').length === 3, session: STUDENT, count: 1 },
  { name: 'TGame_single', page: 'TGame/single.html', save: 'window.submitResult', ready: () => typeof window.submitResult === 'function', started: PLAY_ID_SET, session: STUDENT, count: 1 },
  { name: 'IM_single', page: 'IM/single.html', save: 'window.submitResult', ready: () => typeof window.submitResult === 'function', started: PLAY_ID_SET, session: STUDENT, count: 1 },
];
const RESULT = { score: 3, wrong: 1, accuracy: 75, duration: 1000, stage: 3, levelAccuracy: '', avgReactionMs: 500, questionCount: 4, aimRatio: 0.5, focusMs: 500 };

for (const game of GAMES) {
  test(`${game.name}：後端回 500 時成績留在 localStorage`, async ({ page }) => {
    await recordWrites(page);
    await page.route('**/api/sessions', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"測試失敗"}' }));
    await loginAs(page, game.session);
    await page.evaluate(() => localStorage.clear());
    await page.goto(game.page);
    await page.waitForFunction(game.ready);
    if (game.started) await page.waitForFunction(game.started);
    await page.evaluate(`${game.save}(${JSON.stringify(RESULT)})`);
    await expect.poll(async () => (await pending(page)).length).toBe(game.count);
    const [kept] = await pending(page);
    expect(kept.data.caseId).toBe('S99');
    expect(kept.data.submissionId).toBeTruthy();
  });
}

test('漂浮泡泡雙人：兩人存檔失敗後離開，兩筆都留著', async ({ page }) => {
  await recordWrites(page);
  await page.route('**/api/sessions', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"測試失敗"}' }));
  await loginAs(page, DOUBLE);
  await page.evaluate(() => localStorage.clear());
  await page.clock.install();
  await page.goto('EFT/double.html');
  await expect(page.locator('.player-1 [data-ui="bubble-field"] .bubble')).toHaveCount(3);
  await expect(page.locator('.player-2 [data-ui="bubble-field"] .bubble')).toHaveCount(3);
  for (let stage = 1; stage <= 3; stage++) {
    await page.clock.runFor(65_000);
    if (stage < 3) await page.click('.shared-stage-clear-btn');
  }
  await expect(page.locator('#mid-break')).toBeVisible();
  await page.click('#mid-lobby');
  await failedDialog(page).getByRole('button', { name: '先離開，之後補送', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
  const kept = await pending(page);
  expect(kept.map((payload) => payload.data.caseId).sort()).toEqual(['S88', 'S99']);
  expect(kept.every((payload) => payload.data.mode === 'double')).toBe(true);
});

// 雙人：直接呼叫兩位玩家的存檔（同 double-save.spec.mjs 的做法），後端回 500 時兩筆都要留底。
for (const name of ['DAT', 'TGame']) {
  test(`${name} 雙人：後端回 500 時兩人的成績都留在 localStorage`, async ({ page }) => {
    await recordWrites(page);
    await page.route('**/api/sessions', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"測試失敗"}' }));
    await loginAs(page, DOUBLE);
    await page.evaluate(() => localStorage.clear());
    await page.goto(name === 'DAT' ? 'DAT/double.html?mode=game' : 'TGame/double.html');
    await expect.poll(() => page.evaluate(() => !!window.WebGameOutbox && !!window.WebGameRuntime)).toBe(true);
    if (name === 'DAT') {
      await page.waitForFunction(() => document.querySelectorAll('[data-ui="field"][data-mode="game"]').length === 2);
      await page.evaluate(async () => {
        const { players } = await import(document.querySelector('script[type="module"][src="double.js"]').src);
        await Promise.all(players.map((player) => player.saveRun(3)));
      });
    } else {
      // saveBoth 在 double.js 載入時就有，這一局的 submissionId（session.playId）要等 startGame() 開局才有。
      // 開局前存的成績沒有 submissionId，score-outbox 補拿到票後會再留一份，每位玩家兩筆（#257）。
      await page.waitForFunction(() => typeof session === 'object' && Boolean(session.playId));
      await page.evaluate(() => { saveBoth(3); });
    }
    await expect.poll(async () => (await pending(page)).length, { timeout: 12000 }).toBe(2);
    const kept = await pending(page);
    expect(kept.map((payload) => payload.data.caseId).sort()).toEqual(['S88', 'S99']);
    expect(kept.every((payload) => payload.data.mode === 'double' && payload.data.submissionId)).toBe(true);
    expect(stat(kept[0], 'stage')).toBe(3);
    expect(JSON.stringify(kept)).not.toContain('token');
  });
}
