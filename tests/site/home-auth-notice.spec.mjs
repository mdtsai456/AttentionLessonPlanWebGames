// Home 的「登入已失效」等提示，重新選身分或模式後要消失，重新整理也不再出現。
import { test, expect } from '@playwright/test';

const NOTICES = {
  expired: '登入已失效或身分不符，請重新登入。',
  retry: '無法連線驗證登入，請確認網路後重新嘗試登入。',
};

for (const [reason, text] of Object.entries(NOTICES)) {
  test(`?auth=${reason}：選身分後提示消失，網址拿掉 auth`, async ({ page }) => {
    await page.goto(`Home/index.html?auth=${reason}`);
    const notice = page.getByRole('alert').filter({ hasText: text });
    await expect(notice).toBeVisible();

    await page.locator('[data-role="student"]').click();
    await expect(notice).toHaveCount(0);
    expect(new URL(page.url()).search).toBe('');

    await page.reload();
    await expect(page.getByText(text)).toHaveCount(0);
  });
}

test('選老師也會清掉提示', async ({ page }) => {
  await page.goto('Home/index.html?auth=expired');
  await page.locator('[data-role="teacher"]').click();
  await expect(page.getByText(NOTICES.expired)).toHaveCount(0);
});

for (const [role, home] of [['student', 'Select'], ['teacher', 'Teacher_platform']]) {
  test(`${role} 只是連不上而被送回來：登入還在，按「再試一次」直接回去，不用重打帳密`, async ({ page }) => {
    await page.goto('Home/index.html?auth=expired');
    await page.evaluate((identity) => sessionStorage.setItem('webgame_identity', JSON.stringify(identity)), {
      role, mode: role === 'teacher' ? 'teacher' : 'single',
      logins: [{ token: 'kept-token', account: 'S0001', currentDay: 1 }],
    });
    // 只看有沒有去對的頁面，不必真的打開它。
    await page.route(`**/${home}/index.html`, (route) => route.fulfill({ contentType: 'text/html', body: 'ok' }));
    await page.goto('Home/index.html?auth=retry');
    await page.getByRole('button', { name: '再試一次' }).click();
    await expect(page).toHaveURL(new RegExp(`/${home}/index\\.html$`));
  });
}

test('「再試一次」跟著提示一起消失', async ({ page }) => {
  await page.goto('Home/index.html');
  await page.evaluate(() => sessionStorage.setItem('webgame_identity', JSON.stringify({
    role: 'student', mode: 'single', logins: [{ token: 'kept-token', account: 'S0001', currentDay: 1 }],
  })));
  await page.goto('Home/index.html?auth=retry');
  await expect(page.getByRole('button', { name: '再試一次' })).toBeVisible();
  await page.locator('[data-role="student"]').click();
  await expect(page.getByRole('button', { name: '再試一次' })).toHaveCount(0);
});

test('沒有登入、或登入已失效時，沒有「再試一次」', async ({ page }) => {
  for (const reason of ['retry', 'expired']) {
    await page.goto(`Home/index.html?auth=${reason}`);
    await expect(page.getByText(NOTICES[reason])).toBeVisible();
    await expect(page.getByRole('button', { name: '再試一次' })).toHaveCount(0);
  }
});
