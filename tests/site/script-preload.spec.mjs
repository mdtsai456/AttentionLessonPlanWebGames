// 這個瀏覽器有登入時，驗證身分的同時就平行下載全部功能腳本，驗證通過才照順序執行；沒登入一支都不下載。
import { test, expect } from '@playwright/test';
import { STUDENT, loginAs, waitForPageScripts } from '../support/helpers.mjs';

for (const target of ['DAT/single.html', 'EFT/single.html', 'DCCS/single.html']) {
  test(`${target}：驗證的同時就在下載全部腳本，驗證通過前不執行；每支只抓一次`, async ({ page }) => {
    await loginAs(page, STUDENT);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const requested = [];
    // 只算這一頁載入的腳本：loginAs 經過的登入頁會用 fetch 預抓後面的檔案（shared/prefetch.js），忙的時候還沒抓完。
    page.on('request', (request) => {
      if (request.resourceType() === 'script') requested.push(new URL(request.url()).pathname);
    });

    // 每一頁的第一支功能腳本。卡住它，看其他的有沒有照樣下載。
    await page.route('**/shared/game-runtime.js', async (route) => { await held; await route.continue(); });
    let validate;
    const validating = new Promise((resolve) => { validate = resolve; });
    await page.route('**/api/auth/me', async (route) => { await validating; await route.continue(); });

    const html = await (await page.request.get(target)).text();
    const expected = [
      ...[...html.matchAll(/application\/x-webgame-script" data-src="([^"]+)"/g)].map(([, src]) => src),
      ...html.match(/data-imports="([^"]+)"/)[1].split(' '), // module 往下 import 的檔案也一起抓
    ].map((src) => new URL(src, `http://host/${target}`).pathname);
    expect(expected.length).toBeGreaterThan(5);
    await page.goto(target, { waitUntil: 'commit' });
    await expect.poll(() => expected.filter((path) => !requested.includes(path))).toEqual([]);
    // 還沒驗證：檔案在下載，但一支都沒有執行，畫面也還藏著。
    expect(await page.evaluate(() => typeof window.WebGameApi)).toBe('undefined');
    await expect(page.locator('html')).toHaveCSS('visibility', 'hidden');
    validate();
    await page.waitForResponse('**/api/auth/me');
    expect(await page.evaluate(() => typeof window.WebGameApi)).toBe('undefined');

    release();
    await waitForPageScripts(page);
    expect(await page.evaluate(() => typeof window.WebGameApi)).toBe('object');
    // 預先下載的檔案直接拿來執行，不會再抓一次。
    expect(expected.filter((path) => requested.filter((item) => item === path).length > 1)).toEqual([]);
  });
}

test('沒有登入時一支功能腳本都不下載，直接回登入頁', async ({ page }) => {
  const requested = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname));
  await page.goto('DAT/single.html', { waitUntil: 'commit' });
  await expect(page).toHaveURL(/\/Home\/index\.html/);
  expect(requested.filter((path) => /\/DAT\/.*\.js$|game-session\.js$|dat-questions\.js$/.test(path))).toEqual([]);
});
