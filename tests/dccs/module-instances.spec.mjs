// 每支 DCCS 模組在頁面上只能有一份（#185）。
// 同一個檔案用兩種網址 import（例如一邊帶 ?v=、一邊不帶），瀏覽器會當成兩個模組各執行一次，
// 模組裡的狀態也變成兩份：雙人頁以前就把 ui/overlays.js 載成兩份。

import { test, expect } from '@playwright/test';
import { QUERY, setup } from './helpers.mjs';

const PAGES = [
  { mode: 'single', path: '/DCCS/single.html', ready: '.dccs-level-continue:not([data-break])' },
  { mode: 'double', path: '/DCCS/double.html', ready: '#shared-level' },
];

for (const { mode, path, ready } of PAGES) {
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
    await expect(page.locator(ready).first()).toBeVisible({ timeout: 30_000 });

    expect(urlsByFile.has('/DCCS/js/ui/overlays.js')).toBe(true);
    const loadedTwice = [...urlsByFile.values()].filter((urls) => urls.size > 1).map((urls) => [...urls]);
    expect(loadedTwice).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
}
