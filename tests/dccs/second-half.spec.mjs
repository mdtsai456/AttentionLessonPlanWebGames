// 同一個課次已完成前半（後端有這個課次的 stage 3）：下次進遊戲從第 4 關開始，涵蓋單人與雙人。
// 學生報表（/api/students/{key}/report）由測試模擬；成績經 setup() 的攔截交給共用假後端。
// 預設使用 ?sessionSeconds=60（每關 10 秒），後半那一局約 30 秒遊戲時間。

import { PLAYER1, PLAYER2, mockReport } from '../support/helpers.mjs';
import {
  LEVEL_SECONDS,
  LEVEL_TIMEOUT,
  QUERY,
  SUBMIT_PATH,
  answerLeave,
  drive,
  pendingResults,
  recordNativeDialogs,
  setup,
  stat,
  trackStates,
  watchTracks,
  expect,
  test,
} from './helpers.mjs';

// 第幾位玩家是共用的哪位學生。登入的課次不同：PLAYER1 是 3，PLAYER2 是 1。
const PLAYERS = { 1: PLAYER1, 2: PLAYER2 };
const FIRST_HALF_SUBMISSION_ID = 'first-half-submission';

/** 只完成前半的 stage 3 紀錄。沒給 currentDay 時，mockReports 填那位玩家登入的課次。 */
function firstHalf(mode, overrides = {}) {
  return {
    gameType: 'DCCS',
    mode,
    submissionId: FIRST_HALF_SUBMISSION_ID,
    ...overrides,
    stats: { stage: 3, ...(overrides.stats || {}) },
  };
}

/**
 * 模擬兩位玩家的報表（共用的 mockReport）。recordsBySlot 是 { 第幾位: records }，回傳收到的報表請求
 * { key, token, school }。傳 gate（promise）時，報表等它 resolve 才回應，用來模擬後端很慢。
 */
async function mockReports(page, recordsBySlot, { gate } = {}) {
  const requests = [];
  const recordsByKey = Object.fromEntries(Object.entries(recordsBySlot).map(([slot, records]) => [
    PLAYERS[slot].key,
    records.map((record) => ({ ...record, currentDay: record.currentDay ?? PLAYERS[slot].day })),
  ]));
  await mockReport(page, recordsByKey, async ({ key, authorization, url }) => {
    requests.push({ key, token: (authorization || '').replace(/^Bearer /, ''), school: url.searchParams.get('school') });
    if (gate) await gate;
  });
  return requests;
}

/** 單人版畫面上的關卡提示文字。 */
function singleLevelMessage(page) {
  return page.locator('.dccs-overlay-level:not(.dccs-overlay-break) .dccs-level-message:visible');
}

/** 後半那一局的成績：stage 6、只含第 4～6 關、題數只算後半。 */
function expectSecondHalfPayload(payload) {
  expect(stat(payload, 'stage')).toBe(6);
  expect(stat(payload, 'levelsPlayed')).toBe('4,5,6');
  const levelAccuracy = String(stat(payload, 'levelAccuracy')).split(',');
  expect(levelAccuracy).toHaveLength(3);
  for (const value of levelAccuracy) {
    expect(Number(value)).toBeGreaterThanOrEqual(0);
    expect(Number(value)).toBeLessThanOrEqual(1);
  }
  expect(stat(payload, 'questionCount')).toBe(stat(payload, 'correct') + stat(payload, 'wrong'));
  expect(stat(payload, 'questionCount')).toBeGreaterThan(0);
  // 新的一列：不沿用前半那一筆的 submissionId。
  expect(payload.data.submissionId).toMatch(/^[0-9a-f-]{36}$/);
  expect(payload.data.submissionId).not.toBe(FIRST_HALF_SUBMISSION_ID);
  // duration 只算後半：賽道 3 關的時間加上提示與過關畫面，遠少於整場 6 關。
  const duration = stat(payload, 'duration');
  expect(duration).toBeGreaterThan(3 * LEVEL_SECONDS * 1000);
  expect(duration).toBeLessThan(6 * LEVEL_SECONDS * 1000);
  expect(Math.abs(payload.data.endTime - payload.data.startTime - duration)).toBeLessThan(1000);
}

test.describe('單人版 同一個課次已完成前半：從第 4 關開始', () => {
  test('一進場就是第 4 關、沒有中場；打完只送一筆 stage 6，只含第 4～6 關', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'single');
    const reports = await mockReports(page, { 1: [firstHalf('single')] });
    await page.goto(`/DCCS/single.html${QUERY}`);

    await expect(singleLevelMessage(page)).toHaveText('準備開始第 4 關！', { timeout: 30_000 });
    // 選遊戲頁之後也會讀報表，所以在這裡就先核對。
    expect(reports).toEqual([{ key: PLAYER1.key, token: PLAYER1.token, school: PLAYER1.school }]);
    await page.locator('.dccs-level-continue:not([data-break])').click();
    await watchTracks(page, 'single');
    // 賽道時間從第 3 關結束接著算，進度條從一半開始。
    const [state] = await trackStates(page);
    expect(state.level).toBe(4);
    expect(state.elapsed).toBeGreaterThanOrEqual(3 * LEVEL_SECONDS);
    expect(state.elapsed).toBeLessThan(3 * LEVEL_SECONDS + 5);

    // drive 遇到中場休息畫面會丟錯。
    await drive(page, 'single', 'session-end', 3 * LEVEL_TIMEOUT + 15_000);
    await page.waitForURL(/\/Select\/index\.html/);

    expect(posts).toHaveLength(1);
    expectSecondHalfPayload(posts[0]);
    expect(posts[0].data.mode).toBe('single');
    expect(pageErrors).toEqual([]);
  });

  test('第 4 關離開：什麼都不送，直接回大廳', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'single');
    await mockReports(page, { 1: [firstHalf('single')] });
    await page.goto(`/DCCS/single.html${QUERY}`);
    await expect(singleLevelMessage(page)).toHaveText('準備開始第 4 關！', { timeout: 30_000 });
    await page.locator('.dccs-level-continue:not([data-break])').click();
    await page.waitForTimeout(1000);
    const dialogs = recordNativeDialogs(page);

    await page.locator('#leave-btn').click();
    await answerLeave(page, 'leave');
    await page.waitForURL(/\/Select\/index\.html/);

    expect(posts).toHaveLength(0);
    expect(await pendingResults(page)).toEqual([]);
    expect(dialogs).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('第 5 關離開：不送 stage 3（前半那一列已在後端），什麼都不送', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'single');
    await mockReports(page, { 1: [firstHalf('single')] });
    await page.goto(`/DCCS/single.html${QUERY}`);
    await drive(page, 'single', 'level4-clear', 2 * LEVEL_TIMEOUT);
    await page.locator('.shared-stage-clear-btn').click();
    await watchTracks(page, 'single');
    await expect.poll(async () => (await trackStates(page))[0].level).toBe(5);
    const dialogs = recordNativeDialogs(page);

    await page.locator('#leave-btn').click();
    await answerLeave(page, 'leave');
    await page.waitForURL(/\/Select\/index\.html/);

    expect(posts).toHaveLength(0);
    expect(await pendingResults(page)).toEqual([]);
    expect(dialogs).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('打完第 6 關、成績送出中確定離開：等送完才回大廳，只有一筆 stage 6', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'single', { delayMs: 3000 });
    await mockReports(page, { 1: [firstHalf('single')] });
    await page.goto(`/DCCS/single.html${QUERY}`);
    await drive(page, 'single', 'result', 4 * LEVEL_TIMEOUT);
    await expect.poll(() => posts.length).toBe(1);
    await expect(page.locator('[data-result="lobby"]')).toBeDisabled();
    const dialogs = recordNativeDialogs(page);

    await page.locator('#leave-btn').click();
    await answerLeave(page, 'leave');
    // 送出中不能導頁。
    await page.waitForTimeout(1000);
    expect(new URL(page.url()).pathname).toBe('/DCCS/single.html');
    await expect(page).toHaveURL(/\/Select\/index\.html/, { timeout: 15_000 });

    expect(posts).toHaveLength(1);
    expectSecondHalfPayload(posts[0]);
    expect(await pendingResults(page)).toEqual([]);
    expect(dialogs).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('報表還沒回來：先顯示載入畫面，「離開」照樣能用，什麼都不送', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'single');
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const reports = await mockReports(page, { 1: [firstHalf('single')] }, { gate });
    await page.goto(`/DCCS/single.html${QUERY}`);
    await expect.poll(() => reports.length).toBe(1);
    await expect(page.locator('.dccs-loading-detail:visible')).toHaveCount(1);
    await expect(singleLevelMessage(page)).toHaveCount(0);
    const dialogs = recordNativeDialogs(page);

    await page.locator('#leave-btn').click();
    await answerLeave(page, 'leave');
    await page.waitForURL(/\/Select\/index\.html/);
    release();

    expect(posts).toHaveLength(0);
    expect(dialogs).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('報表晚 2 秒才回來：等到結果才出關卡提示，照樣從第 4 關開始', async ({ page }) => {
    const { pageErrors } = await setup(page, 'single');
    await mockReports(page, { 1: [firstHalf('single')] }, {
      gate: new Promise((resolve) => setTimeout(resolve, 2000)),
    });
    await page.goto(`/DCCS/single.html${QUERY}`);
    await expect(singleLevelMessage(page)).toHaveText('準備開始第 4 關！', { timeout: 30_000 });
    expect(pageErrors).toEqual([]);
  });

  for (const [name, records] of [
    ['報表沒有紀錄', []],
    ['這個課次已有 stage 6（已經 100%）', [firstHalf('single'), firstHalf('single', { stats: { stage: 6 } })]],
    ['只有雙人模式的前半', [firstHalf('double')]],
    ['只有別的課次的前半', [firstHalf('single', { currentDay: 2 })]],
    ['只有別的遊戲的前半', [firstHalf('single', { gameType: 'DAT' })]],
  ]) {
    test(`${name}：照舊從第 1 關開始`, async ({ page }) => {
      const { pageErrors } = await setup(page, 'single');
      const reports = await mockReports(page, { 1: records });
      await page.goto(`/DCCS/single.html${QUERY}`);
      await expect(singleLevelMessage(page)).toHaveText('準備開始第 1 關！', { timeout: 30_000 });
      expect(reports).toHaveLength(1);
      expect(pageErrors).toEqual([]);
    });
  }
});

test.describe('雙人版 同一個課次已完成前半：兩人都符合才從第 4 關開始', () => {
  test('兩人都只完成前半：第 4 關開始、沒有中場；打完各送一筆 stage 6，同一個新的 pairId', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'double');
    const reports = await mockReports(page, { 1: [firstHalf('double')], 2: [firstHalf('double')] });
    await page.goto(`/DCCS/double.html${QUERY}`);

    await expect(page.locator('#shared-level-message')).toHaveText('準備開始第 4 關！', { timeout: 30_000 });
    // 第 2 位用自己的 token 讀自己的報表。選遊戲頁之後也會讀報表，所以在這裡就先核對。
    expect(reports.map(({ key, token }) => `${key}:${token}`).sort())
      .toEqual([`${PLAYER1.key}:${PLAYER1.token}`, `${PLAYER2.key}:${PLAYER2.token}`].sort());
    await page.locator('#shared-continue').click();
    await watchTracks(page, 'double');
    for (const state of await trackStates(page)) {
      expect(state.level).toBe(4);
      expect(state.elapsed).toBeGreaterThanOrEqual(3 * LEVEL_SECONDS);
    }

    await drive(page, 'double', 'session-end', 3 * LEVEL_TIMEOUT + 15_000);
    await page.waitForURL(/\/Select\/index\.html/);

    expect(posts).toHaveLength(2);
    expect(posts.map((payload) => payload.data.caseId).sort()).toEqual(['S88', 'S99']);
    for (const payload of posts) {
      expectSecondHalfPayload(payload);
      expect(payload.data.mode).toBe('double');
    }
    expect(new Set(posts.map((payload) => payload.data.pairId)).size).toBe(1);
    expect(posts[0].data.submissionId).not.toBe(posts[1].data.submissionId);
    expect(pageErrors).toEqual([]);
  });

  test('只有一人完成前半：從第 1 關開始', async ({ page }) => {
    const { pageErrors } = await setup(page, 'double');
    await mockReports(page, { 1: [firstHalf('double')], 2: [firstHalf('single')] });
    await page.goto(`/DCCS/double.html${QUERY}`);
    await expect(page.locator('#shared-level-message')).toHaveText('準備開始第 1 關！', { timeout: 30_000 });
    expect(pageErrors).toEqual([]);
  });

  // 雙人版載入與關卡提示時，共用遮罩本來就蓋住「離開」，這裡只看不再是空白畫面。
  test('報表還沒回來：先顯示載入畫面，回來後從第 4 關開始', async ({ page }) => {
    const { pageErrors } = await setup(page, 'double');
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const reports = await mockReports(page, { 1: [firstHalf('double')], 2: [firstHalf('double')] }, { gate });
    await page.goto(`/DCCS/double.html${QUERY}`);
    await expect.poll(() => reports.length).toBe(2);
    await expect(page.locator('#shared-loading')).toBeVisible();
    await expect(page.locator('#shared-level-message')).not.toBeVisible();

    release();
    await expect(page.locator('#shared-level-message')).toHaveText('準備開始第 4 關！', { timeout: 30_000 });
    expect(pageErrors).toEqual([]);
  });

  test('報表晚 2 秒才回來：照樣從第 4 關開始', async ({ page }) => {
    const { pageErrors } = await setup(page, 'double');
    await mockReports(page, { 1: [firstHalf('double')], 2: [firstHalf('double')] }, {
      gate: new Promise((resolve) => setTimeout(resolve, 2000)),
    });
    await page.goto(`/DCCS/double.html${QUERY}`);
    await expect(page.locator('#shared-level-message')).toHaveText('準備開始第 4 關！', { timeout: 30_000 });
    expect(pageErrors).toEqual([]);
  });

  test('第 5 關離開：兩位都不送 stage 3，什麼都不送', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'double');
    await mockReports(page, { 1: [firstHalf('double')], 2: [firstHalf('double')] });
    await page.goto(`/DCCS/double.html${QUERY}`);
    await drive(page, 'double', 'level4-clear', 2 * LEVEL_TIMEOUT);
    await page.locator('.shared-stage-clear-btn').click();
    await watchTracks(page, 'double');
    await expect.poll(async () => (await trackStates(page)).map((state) => state.level)).toEqual([5, 5]);
    const dialogs = recordNativeDialogs(page);

    await page.locator('#leave-btn').click();
    await answerLeave(page, 'leave');
    await page.waitForURL(/\/Select\/index\.html/);

    expect(posts).toHaveLength(0);
    expect(await pendingResults(page)).toEqual([]);
    expect(dialogs).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

// #150：中場休息時第 3 關存檔失敗（dccs_pending_* 還在這台電腦），學生重新整理。賽道攔截自己的補送和
// 查報表同時開始的話，報表在補送寫進去之前就回來，又從第 1 關開始。補送結束才查報表。
test('單人版 第 3 關成績還在這台電腦：先補送完才查報表，從第 4 關開始', async ({ page }) => {
  await setup(page, 'single');
  const resent = [];
  let saved = false;
  // 後註冊的 route 優先：補送慢一點，報表若沒等補送，一定先回來。
  await page.route(`**${SUBMIT_PATH}`, async (route) => {
    resent.push(route.request().postDataJSON());
    await new Promise((resolve) => setTimeout(resolve, 1500));
    saved = true;
    await route.fulfill({ status: 201, contentType: 'application/json', body: '{"sessionId":1}' });
  });
  await page.addInitScript((player) => {
    if (window.sessionStorage.getItem('seeded')) return;
    window.sessionStorage.setItem('seeded', '1');
    window.localStorage.setItem('dccs_pending_1_seed', JSON.stringify({
      lessonId: 'lesson_DCCS',
      data: {
        grade: player.grade, caseId: player.caseId, school: player.school, currentDay: player.day, mode: 'single',
        startTime: 1765000000000, endTime: 1765000060000, submissionId: 'midway-play',
        stats: [{ apiname: 'DCCS_stage', value: 3 }],
      },
    }));
  }, PLAYER1);
  await page.route('**/api/students/*/report*', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ records: saved ? [firstHalf('single', { submissionId: 'midway-play', currentDay: PLAYER1.day })] : [] }),
  }));
  await page.goto(`/DCCS/single.html${QUERY}`);

  await expect(singleLevelMessage(page)).toHaveText('準備開始第 4 關！', { timeout: 30_000 });
  expect(resent.map((payload) => payload.data.submissionId)).toEqual(['midway-play']);
  expect(await pendingResults(page)).toEqual([]);
});
