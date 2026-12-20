import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { SITE_ROOT } from '../site.mjs';
// 舊網址轉址。repo 根目錄的 frontend/ 已在 PR #22（1e1162b）整個移除；舊的 /app/...、/demo 網址
// 由後端 main.py 的 _LEGACY_REDIRECTS 處理，見 backend/tests/test_legacy_redirects.py、test_demo.py。
// 靜態轉址頁 backend/demo/index.html 已在 #180 刪除（只有靜態部署會用到，正式站在 Railway）。

// 正式站對不存在的路徑回傳根目錄 index.html，網址仍停在原路徑。
// 轉址必須從網站根目錄起算，不能在 /DCCS/ 後面一直接上 Home。
test('不存在的路徑載入入口時導向 Home', async ({ page }) => {
  const entry = fs.readFileSync(path.join(SITE_ROOT, 'index.html'), 'utf8');
  await page.route('**/DCCS/index.html', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: entry,
  }));
  await page.goto('/DCCS/index.html');
  await expect(page).toHaveURL((url) => url.pathname === '/Home/index.html');
});
