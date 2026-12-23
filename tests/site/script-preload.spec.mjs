// 功能腳本在登入驗證期間就先下載，驗證通過才執行。
import { test, expect } from '@playwright/test';
import { STUDENT, loginAs, waitForPageScripts } from '../support/helpers.mjs';

for (const target of ['DAT/single.html', 'EFT/single.html', 'DCCS/single.html']) {
  test(`${target}：驗證還沒回應時腳本已經下載，但沒有執行`, async ({ page }) => {
    await loginAs(page, STUDENT);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/auth/me', async (route) => { await held; await route.continue(); });
    const requested = [];
    page.on('request', (request) => requested.push(new URL(request.url()).pathname));

    await page.goto(target);
    const expected = await page.evaluate(() => [...document.querySelectorAll('script[type="application/x-webgame-script"]')]
      .map((script) => new URL(script.dataset.src, location.href).pathname));
    expect(expected.length).toBeGreaterThan(5);
    await expect.poll(() => expected.filter((path) => !requested.includes(path))).toEqual([]);
    expect(await page.evaluate(() => typeof window.WebGameApi)).toBe('undefined');

    release();
    await waitForPageScripts(page);
    expect(await page.evaluate(() => typeof window.WebGameApi)).toBe('object');
    // 預先下載的檔案直接拿來執行，不會再抓一次。
    expect(expected.filter((path) => requested.filter((item) => item === path).length > 1)).toEqual([]);
  });
}
