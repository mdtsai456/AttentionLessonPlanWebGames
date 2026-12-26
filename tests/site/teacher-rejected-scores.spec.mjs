// #139：老師後台列出學生電腦回報的被退回成績，處理完按「已處理」。
import { test, expect } from '@playwright/test';
import { TEACHER, loginAs, routeStudents, waitForPageScripts } from '../support/helpers.mjs';

const ITEM = {
  id: 5, studentKey: 'G1_S001', gameType: 'TGame', mode: 'double', currentDay: 3, stage: 3,
  playedAt: '2026-12-18T04:00:00Z', status: 400, reason: '缺少成績票', reportedAt: '2026-12-19T01:02:03Z',
};

/** 攔截清單與「已處理」：list 是每次 GET 依序回的內容（最後一個重複用）；回傳記下的 POST 路徑。 */
async function routeRejected(page, list, resolveReply = { status: 200, body: { resolved: true } }) {
  const resolved = [];
  let index = 0;
  await page.route('**/api/me/rejected-scores', (route) => {
    const reply = list[Math.min(index, list.length - 1)];
    index += 1;
    return route.fulfill({ status: reply.status || 200, contentType: 'application/json', body: JSON.stringify(reply.body ?? reply) });
  });
  await page.route('**/api/me/rejected-scores/*/resolve', (route) => {
    resolved.push({ path: new URL(route.request().url()).pathname, authorization: route.request().headers().authorization });
    return route.fulfill({ status: resolveReply.status, contentType: 'application/json', body: JSON.stringify(resolveReply.body) });
  });
  return resolved;
}

async function openTeacher(page) {
  await routeStudents(page, [['G1', 'S001', 1]]);
  await loginAs(page, TEACHER);
  await page.goto('Teacher_platform/index.html');
  await waitForPageScripts(page);
}

const panel = (page) => page.locator('#rejected-scores');

test('沒有被退回的成績時整塊不顯示', async ({ page }) => {
  await routeRejected(page, [{ school: 'TEST', total: 0, rejected: [] }]);
  await openTeacher(page);
  await expect(page.locator('#student-select option')).toHaveCount(2);
  await expect(panel(page)).toBeHidden();
});

test('列出被退回的成績：學生、遊戲、第幾天、原因、台灣時間；按「已處理」後重新讀取並拿掉', async ({ page }) => {
  const resolved = await routeRejected(page, [
    { school: 'TEST', total: 2, rejected: [ITEM, { ...ITEM, id: 6, studentKey: 'G1_S002', gameType: 'EFT', mode: 'single', stage: null, currentDay: null, reason: null, status: 422 }] },
    { school: 'TEST', total: 1, rejected: [{ ...ITEM, id: 6, studentKey: 'G1_S002', gameType: 'EFT', mode: 'single', stage: null, currentDay: null, reason: null, status: 422 }] },
  ]);
  await openTeacher(page);

  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#rejected-sub')).toHaveText('共 2 筆還沒處理。');
  const rows = page.locator('#rejected-tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('td').first()).toHaveText('G1_S001');
  await expect(rows.nth(0)).toContainText('勇闖迷宮（雙人，第 3 關）');
  await expect(rows.nth(0)).toContainText('第 3 天');
  await expect(rows.nth(0)).toContainText('缺少成績票');
  await expect(rows.nth(0)).toContainText('2026-12-19 09:02');
  await expect(rows.nth(1)).toContainText('G1_S002');
  await expect(rows.nth(1)).toContainText('漂浮泡泡（單人）');
  await expect(rows.nth(1)).toContainText('系統拒絕（HTTP 422）');

  await rows.nth(0).getByRole('button', { name: /已處理/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(page.locator('#rejected-sub')).toHaveText('共 1 筆還沒處理。');
  expect(resolved).toEqual([{ path: '/api/me/rejected-scores/5/resolve', authorization: expect.stringMatching(/^Bearer teacher-token/) }]);
});

test('總數比列出的多時說明只列最新的', async ({ page }) => {
  await routeRejected(page, [{ school: 'TEST', total: 250, rejected: [ITEM] }]);
  await openTeacher(page);
  await expect(page.locator('#rejected-sub')).toHaveText('共 250 筆還沒處理，這裡列出最新的 1 筆。');
});

test('讀取失敗時說明並可重新整理', async ({ page }) => {
  await routeRejected(page, [{ status: 500, body: { detail: 'x' } }, { school: 'TEST', total: 1, rejected: [ITEM] }]);
  await openTeacher(page);
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#rejected-sub')).toHaveText('被退回的成績讀取失敗，請按「重新整理」再試。');

  await page.locator('#rejected-refresh').click();
  await expect(page.locator('#rejected-tbody tr')).toHaveCount(1);
});

test('標記失敗時說明，按鈕可以再按', async ({ page }) => {
  await routeRejected(page, [{ school: 'TEST', total: 1, rejected: [ITEM] }], { status: 500, body: { detail: 'x' } });
  await openTeacher(page);
  const button = page.locator('#rejected-tbody').getByRole('button', { name: /已處理/ });
  await button.click();
  await expect(page.locator('#rejected-status')).toHaveText('標記失敗，請稍後再試。');
  await expect(button).toBeEnabled();
});

test('這一筆已不存在（404，例如學生被刪除）時也當成處理完，重新讀取', async ({ page }) => {
  await routeRejected(page, [
    { school: 'TEST', total: 1, rejected: [ITEM] },
    { school: 'TEST', total: 0, rejected: [] },
  ], { status: 404, body: { detail: '查無這筆紀錄' } });
  await openTeacher(page);
  await page.locator('#rejected-tbody').getByRole('button', { name: /已處理/ }).click();
  await expect(panel(page)).toBeHidden();
  await expect(page.locator('#rejected-status')).toHaveText('');
});

test('重新整理還在讀時按「已處理」：等那次讀完再重讀一次，不會又畫出剛處理的那一列', async ({ page }) => {
  // 第 1 次讀取：有一筆。第 2 次（重新整理）卡住，回的是標記前的清單。第 3 次：已經沒有了。
  const replies = [[ITEM], [ITEM], []];
  let reads = 0;
  let releaseRefresh;
  const refreshHeld = new Promise((resolve) => { releaseRefresh = resolve; });
  await page.route('**/api/me/rejected-scores', async (route) => {
    const index = Math.min(reads, replies.length - 1);
    reads += 1;
    if (index === 1) await refreshHeld;
    const rejected = replies[index];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ school: 'TEST', total: rejected.length, rejected }) });
  });
  await page.route('**/api/me/rejected-scores/*/resolve', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ resolved: true }),
  }));
  await openTeacher(page);
  await expect(page.locator('#rejected-tbody tr')).toHaveCount(1);

  await page.locator('#rejected-refresh').click();
  await expect.poll(() => reads).toBe(2);
  await page.locator('#rejected-tbody').getByRole('button', { name: /已處理/ }).click();
  releaseRefresh();

  await expect.poll(() => reads).toBe(3);
  await expect(panel(page)).toBeHidden();
});

test('按「已處理」帶上清單寫的關卡；剛才又有新的被退回（409）時重新讀取並提醒確認', async ({ page }) => {
  await routeRejected(page, [
    { school: 'TEST', total: 1, rejected: [ITEM] },
    { school: 'TEST', total: 1, rejected: [{ ...ITEM, stage: 6 }] },
  ], { status: 409, body: { detail: '這一局又有新的成績被退回' } });
  await openTeacher(page);
  const row = page.locator('#rejected-tbody tr');
  await expect(row).toContainText('第 3 關');
  const request = page.waitForRequest('**/resolve');
  await row.getByRole('button', { name: /已處理/ }).click();
  expect((await request).postDataJSON()).toEqual({ stage: 3 });
  await expect(row).toContainText('第 6 關');
  await expect(page.locator('#rejected-status')).toHaveText('這一局剛才又有新的成績被退回，請確認後再按「已處理」。');
  await expect(page.locator('#rejected-refresh')).toBeFocused();
});
