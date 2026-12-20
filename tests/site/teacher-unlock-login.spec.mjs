// 老師後台：替密碼輸錯太多次、被暫停登入的學生解除鎖定。
import { test, expect } from '@playwright/test';
import { TEACHER, loginAs, routeStudents } from '../support/helpers.mjs';

/** 攔截解除鎖定的請求，回傳 reply；回傳的陣列記下每次請求的路徑與 Authorization。 */
async function routeUnlock(page, reply) {
  const calls = [];
  await page.route('**/api/me/students/*/unlock-login', (route) => {
    const request = route.request();
    calls.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
      authorization: request.headers().authorization,
    });
    return typeof reply === 'function' ? reply(route) : route.fulfill(reply);
  });
  return calls;
}

async function openStudent(page, studentKey = 'G1_S001') {
  await routeStudents(page, [['G1', 'S001', 1], ['G1', 'S002', 1]]);
  await loginAs(page, TEACHER);
  await page.goto('Teacher_platform/index.html');
  await page.locator('#student-select').selectOption(studentKey);
}

const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

test('按下解除登入鎖定，替目前選的學生送出請求並顯示已解除', async ({ page }) => {
  const calls = await routeUnlock(page, json({ wasLocked: true }));
  await openStudent(page);

  await page.locator('#unlock-login').click();

  await expect(page.locator('#unlock-login-status')).toHaveText('已解除，學生現在可以登入。');
  expect(calls).toHaveLength(1);
  expect(calls[0].method).toBe('POST');
  expect(calls[0].path).toBe('/api/me/students/G1_S001/unlock-login');
  expect(calls[0].authorization).toMatch(/^Bearer teacher-token/);
});

test('學生本來就沒被鎖時，告知沒有被鎖定', async ({ page }) => {
  await routeUnlock(page, json({ wasLocked: false }));
  await openStudent(page);

  await page.locator('#unlock-login').click();

  await expect(page.locator('#unlock-login-status')).toHaveText('這個帳號目前沒有被鎖定。');
});

test('後端拒絕或出錯時顯示失敗，按鈕可以再按', async ({ page }) => {
  await routeUnlock(page, { status: 500, contentType: 'application/json', body: '{"detail":"x"}' });
  await openStudent(page);

  await page.locator('#unlock-login').click();

  await expect(page.locator('#unlock-login-status')).toHaveText('解除失敗，請稍後再試。');
  await expect(page.locator('#unlock-login')).toBeEnabled();
});

test('換成別的學生後，上一位的解除結果不留在畫面上', async ({ page }) => {
  await routeUnlock(page, json({ wasLocked: true }));
  await openStudent(page);
  await page.locator('#unlock-login').click();
  await expect(page.locator('#unlock-login-status')).not.toHaveText('');

  await page.locator('#student-select').selectOption('G1_S002');

  await expect(page.locator('#unlock-login-status')).toHaveText('');
});
