// 每支 DCCS 模組在頁面上只能有一份（#185）。
// 同一個檔案用兩種網址 import（例如一邊帶 ?v=、一邊不帶），瀏覽器會當成兩個模組各執行一次，
// 模組裡的狀態也變成兩份。

import { QUERY, gameScreen, setup, expect, test } from './helpers.mjs';

const PAGES = [
  { mode: 'single', path: '/DCCS/single.html' },
  { mode: 'double', path: '/DCCS/double.html' },
];

for (const { mode, path } of PAGES) {
  test(`${mode}：每支 DCCS 模組只用一種網址載入`, async ({ page }) => {
    const { pageErrors } = await setup(page, mode);
    const urlsByFile = new Map();
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (request.resourceType() !== 'script' || !url.pathname.startsWith('/DCCS/js/')) return;
      const urls = urlsByFile.get(url.pathname) ?? new Set();
      urls.add(url.href);
      urlsByFile.set(url.pathname, urls);
    });

    await page.goto(`${path}${QUERY}`);
    await expect(gameScreen(page, 'level')).toBeVisible({ timeout: 30_000 });

    expect(urlsByFile.has('/DCCS/js/ui/screens.js')).toBe(true);
    const loadedTwice = [...urlsByFile.values()].filter((urls) => urls.size > 1).map((urls) => [...urls]);
    expect(loadedTwice).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
}
