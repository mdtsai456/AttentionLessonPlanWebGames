import { test, expect } from '@playwright/test';
import { GUARDED_PAGES, DOUBLE_PAGES, SHARED_TUTORIALS } from '../site.mjs';
import { STUDENT, DOUBLE, TEACHER, HOME_URL, loginAs, recordWrites, withLogin, storedIdentity, storedTokens } from './helpers.mjs';
const all = [...GUARDED_PAGES, ...DOUBLE_PAGES, 'Teacher_platform/index.html'];
for (const pagePath of all) {
  const teacher = pagePath.startsWith('Teacher_platform/');
  const session = teacher ? TEACHER : DOUBLE_PAGES.includes(pagePath) ? DOUBLE : STUDENT;
  const scenarios = [
    ['未登入', null],
    ['身分資料壞掉', '{'],
    ['殘留資料無 token', { ...session, logins: session.logins.map((login) => ({ ...login, token: '' })) }],
    ['撤銷 token', session],
    ['缺少角色', { ...session, role: '' }],
    ['假 token', withLogin(session, 0, { token: 'fake' })],
    ['過期 token', withLogin(session, 0, { token: 'expired' })],
    ['冒用角色', withLogin(session, 0, { token: teacher ? 'student-token' : 'teacher-token' })],
  ];
  for (const [label, state] of scenarios) {
    test(`${pagePath} ${label} 不啟動功能腳本`, async ({ page, request }) => {
      const scripts = [], writes = await recordWrites(page);
      page.on('request', (req) => { if (/\.(?:m?js)(?:\?|$)/.test(req.url())) scripts.push(req.url()); });
      await loginAs(page, state);
      if (label === '撤銷 token') {
        const token = (await storedTokens(page)).at(-1);
        await request.get(`/__test/revoke?token=${encodeURIComponent(token)}`);
      }
      scripts.length = 0;
      await page.goto(pagePath);
      await expect(page).toHaveURL(HOME_URL);
      // login-share.js 在驗證前載入，只負責把共用的登入帶進 sessionStorage，不含功能。
      const functional = scripts.filter((url) => !/\/Home\/|\/shared\/(?:api-base|login-share|require-student|api)\.js/.test(url));
      expect(functional).toEqual([]);
      // 登入失效時 require-student.js 向後端登出這組 token（WebGameAuth.invalidate），不是功能腳本的寫入。
      expect(writes.filter((write) => !/\/api\/auth\/logout$/.test(write.url))).toEqual([]);
    });
  }
  test(`${pagePath} 正常登入顯示`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    await loginAs(page, session);
    await page.goto(pagePath);
    await expect.poll(() => page.evaluate(() => !!window.WebGameAuth?.active)).toBe(true);
    await expect.poll(() => page.evaluate(() => document.querySelectorAll('script[type="application/x-webgame-script"]').length)).toBe(0);
    expect(new URL(page.url()).pathname).toBe('/' + pagePath);
    expect(errors).toEqual([]);
  });
}
for (const pagePath of DOUBLE_PAGES) {
  for (const [label, identity] of [
    ['缺主要 token', withLogin(DOUBLE, 0, { token: '' })],
    ['缺搭檔 token', withLogin(DOUBLE, 1, { token: '' })],
    ['搭檔 token 無效', withLogin(DOUBLE, 1, { token: 'fake' })],
    ['雙人只有一位', { ...DOUBLE, logins: DOUBLE.logins.slice(0, 1) }],
  ]) {
    test(`${pagePath} ${label}`, async ({ page }) => {
      await loginAs(page, identity);
      await page.goto(pagePath);
      await expect(page).toHaveURL(HOME_URL);
    });
  }
}
for (const token of ['offline', 'slow']) {
  test(`${token} 驗證失敗顯示重試提示並保留登入`, async ({ page }) => {
    await loginAs(page, withLogin(STUDENT, 0, { token }));
    await page.goto('DAT_single/DAT_single.html');
    await expect(page).toHaveURL(HOME_URL, { timeout: 8000 });
    await expect(page.getByRole('alert').filter({ hasText: '重新嘗試登入' })).toBeVisible();
    expect((await storedTokens(page))[0]).toContain(token);
  });
}

// Select 與兩種模式共用的說明頁，單人、雙人都進得去。
for (const path of [...GUARDED_PAGES.filter((path) => !path.startsWith('Select/') && !SHARED_TUTORIALS.includes(path)), ...DOUBLE_PAGES]) {
  test(`${path} 合法登入進錯模式回選單`, async ({ page }) => {
    const doublePage = DOUBLE_PAGES.includes(path);
    await loginAs(page, doublePage ? STUDENT : DOUBLE);
    await page.goto(path);
    await expect(page).toHaveURL(path === 'DCCS_single/index.html' ? /DCCS_double\/index.html$/ : /Select\/index.html$/);
    expect((await storedIdentity(page)).role).toBe('student');
  });
}
