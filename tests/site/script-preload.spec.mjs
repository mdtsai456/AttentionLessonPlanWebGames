// 登入驗證通過後平行下載全部功能腳本，再照順序執行；驗證前一支都不下載。
import { test, expect } from '@playwright/test';
import { STUDENT, loginAs, waitForPageScripts } from '../support/helpers.mjs';

for (const target of ['DAT/single.html', 'EFT/single.html', 'DCCS/single.html']) {
  test(`${target}：驗證通過後，第一支還沒回來就已經在下載其餘的；每支只抓一次`, async ({ page }) => {
    await loginAs(page, STUDENT);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const requested = [];
    page.on('request', (request) => requested.push(new URL(request.url()).pathname));

    // 每一頁的第一支功能腳本。卡住它，看其他的有沒有照樣下載。
    await page.route('**/shared/game-runtime.js', async (route) => { await held; await route.continue(); });
    await page.route('**/api/auth/me', async (route) => { await new Promise((done) => setTimeout(done, 500)); await route.continue(); });

    const html = await (await page.request.get(target)).text();
    const expected = [
      ...[...html.matchAll(/application\/x-webgame-script" data-src="([^"]+)"/g)].map(([, src]) => src),
      ...html.match(/data-imports="([^"]+)"/)[1].split(' '), // module 往下 import 的檔案也一起抓
    ].map((src) => new URL(src, `http://host/${target}`).pathname);
    expect(expected.length).toBeGreaterThan(5);
    const validated = page.waitForResponse('**/api/auth/me');
    await page.goto(target, { waitUntil: 'commit' });
    await page.waitForFunction(() => document.readyState !== 'loading');
    expect(expected.filter((path) => requested.includes(path))).toEqual([]);
    await validated;
    await expect.poll(() => expected.filter((path) => !requested.includes(path))).toEqual([]);
    expect(await page.evaluate(() => typeof window.WebGameApi)).toBe('undefined');

    release();
    await waitForPageScripts(page);
    expect(await page.evaluate(() => typeof window.WebGameApi)).toBe('object');
    // 預先下載的檔案直接拿來執行，不會再抓一次。
    expect(expected.filter((path) => requested.filter((item) => item === path).length > 1)).toEqual([]);
  });
}
