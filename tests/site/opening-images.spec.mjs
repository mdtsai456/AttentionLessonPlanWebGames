import { expect, test } from '@playwright/test';
import { DOUBLE, STUDENT, loginAs, waitForPageScripts } from '../support/helpers.mjs';

// 開局的圖寫在每個遊戲頁的 data-images：驗證身分的同時就開始下載，說明頁也照它預抓。
// 少寫一張，那張就要等腳本執行到一半才下載；多寫一張，每次開局都白抓。
const PAGES = [
  ...['DCCS', 'DAT', 'EFT', 'TGame', 'IM'].map((game) => [`${game}/single.html`, STUDENT]),
  ...['DCCS', 'DAT', 'EFT', 'TGame'].map((game) => [`${game}/double.html`, DOUBLE]),
];

// 不在清單裡的：過關畫面的背景（登入頁已經抓過）、照題目隨機挑的物品與動物。
const NOT_LISTED = [/\/Home\/img\/HomeBack\.webp$/, /\/TGame\/img\/items\//, /\/DAT\/assets\/animals\/(?!rabbit)/];

const pathname = (url) => new URL(url).pathname;

for (const [path, login] of PAGES) {
  test(`${path}：data-images 就是開局真正用到的圖，每張只下載一次`, async ({ page }) => {
    await loginAs(page, login);
    const requested = [];
    page.on('request', (request) => {
      if (request.resourceType() === 'image' && request.url().startsWith('http')) requested.push(pathname(request.url()));
    });
    const open = async () => {
      requested.length = 0;
      await page.goto(path);
      await waitForPageScripts(page);
      await expect(page.locator('.webgame-image-wait')).toHaveCount(0);
      await page.waitForLoadState('networkidle');
      return [...requested];
    };

    // 先拿掉清單開一次：這時下載的全是遊戲自己要的圖。
    let listed;
    await page.route((url) => url.pathname.endsWith(path), async (route) => {
      const response = await route.fetch();
      const html = await response.text();
      const [attribute, list] = html.match(/\s+data-images="([^"]*)"/);
      listed = list.trim().split(/\s+/).map((src) => pathname(new URL(src, response.url())));
      await route.fulfill({ response, body: html.replace(attribute, '') });
    });
    const needed = (await open()).filter((src) => !NOT_LISTED.some((rule) => rule.test(src)));
    expect([...listed].sort()).toEqual([...new Set(needed)].sort());

    await page.unrouteAll();
    const withList = await open();
    for (const src of listed) expect(withList.filter((item) => item === src), src).toHaveLength(1);
  });
}
