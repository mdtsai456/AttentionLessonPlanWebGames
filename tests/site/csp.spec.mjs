// 每一頁都在正式站的 Content-Security-Policy（backend/csp.json）下載入，沒有任何違規（#236）。
// 整輪測試另有 csp-teardown.mjs 收所有測試的違規回報；這裡逐頁檢查，失敗時直接指出是哪一頁。
// 最後一個測試確認規則真的生效：行內 script 不執行、別的網站的圖與 fetch 被擋，違規回報送得回假後端。
import { test, expect } from '@playwright/test';
import { GUARDED_PAGES, DOUBLE_PAGES } from '../support/site.mjs';
import { STUDENT, DOUBLE, TEACHER, loginAs, waitForPageScripts } from '../support/helpers.mjs';
import { contentSecurityPolicy, ASSET_ORIGIN, CSP_REPORT_PATH } from '../support/csp.mjs';
import { startFakeBackend } from '../support/server.mjs';

// 頁面的 securitypolicyviolation 事件記在 window.__cspViolations，文件一建立就開始聽。
function recordViolations() {
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__cspViolations.push(`${event.effectiveDirective} 擋下 ${event.blockedURI || 'inline'}（${event.sourceFile}:${event.lineNumber}）`);
  });
}

// 17 個頁面與打開它要的登入；game 是頁面在 require-student.js 的 data-game 寫的遊戲代號。
const PAGES = [
  { path: 'Home/index.html', login: null },
  ...GUARDED_PAGES.map((path) => ({ path, login: STUDENT })),
  ...DOUBLE_PAGES.map((path) => ({ path, login: DOUBLE })),
  { path: 'Teacher_platform/index.html', login: TEACHER },
].map((page) => ({ ...page, game: /^(\w+)\/(single|double)\.html$/.exec(page.path)?.[1] }));

test('盤點：17 個頁面都檢查到', () => {
  expect(PAGES).toHaveLength(17);
  expect(new Set(PAGES.map((page) => page.path)).size).toBe(17);
});

for (const { path, login, game } of PAGES) {
  test(`${path}：帶正式站的 CSP，載入完沒有任何違規`, async ({ page }) => {
    const consoleViolations = [];
    page.on('console', (message) => {
      if (/Content Security Policy/i.test(message.text())) consoleViolations.push(message.text());
    });
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.addInitScript(recordViolations);
    if (login) await loginAs(page, login);

    const response = await page.goto(path);
    expect(response.headers()['content-security-policy']).toBe(`${contentSecurityPolicy()}; report-uri ${CSP_REPORT_PATH}`);
    await expect(page).toHaveURL((url) => url.pathname === `/${path}`);
    if (login) await waitForPageScripts(page);
    // 字型（Google Fonts 與本站的 woff2）與頁面一開始要的圖、API 都等它們回來。
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);

    expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);
    expect(consoleViolations).toEqual([]);
    expect(errors).toEqual([]);
    // 遊戲代號原本是行內 <script> 設的，現在由 require-student.js 讀 data-game。
    expect(await page.evaluate(() => window.WEBGAME_GAME_ID)).toBe(game);
  });
}

test('規則真的生效：行內 script 不執行、只准素材平台的圖、fetch 只打本站，違規回報送回假後端', async ({ page }) => {
  // 另開一份假後端：這裡故意製造的違規不能算進整輪的檢查（csp-teardown.mjs 只看主要那份）。
  const backend = await startFakeBackend({ logCsp: false });
  try {
    await page.route(`${ASSET_ORIGIN}/**`, (route) => route.fulfill({ status: 404, body: '' }));
    await page.addInitScript(recordViolations);
    await page.goto(`${backend.origin}/Home/index.html`);

    const result = await page.evaluate(async (assetOrigin) => {
      const script = document.createElement('script');
      script.textContent = 'window.__inlineRan = true;';
      document.head.append(script);
      const load = (src) => new Promise((resolve) => {
        const image = new Image();
        image.onload = () => resolve('load');
        image.onerror = () => resolve('error');
        image.src = src;
      });
      // 1×1 的透明 GIF（勇闖迷宮的文字卡是 data: 的 SVG）。
      const dataImage = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      let fetched;
      try { await fetch('https://elsewhere.test/steal'); fetched = 'sent'; } catch { fetched = 'blocked'; }
      return {
        inline: window.__inlineRan === true,
        data: await load(dataImage),
        // 素材平台的圖沒被 CSP 擋：送出去了，回 404 才是 error。
        asset: await load(`${assetOrigin}/uploads/x.png`),
        elsewhere: await load('https://elsewhere.test/x.png'),
        fetched,
      };
    }, ASSET_ORIGIN);
    expect(result).toEqual({ inline: false, data: 'load', asset: 'error', elsewhere: 'error', fetched: 'blocked' });

    const blocked = ['connect-src', 'img-src', 'script-src-elem'];
    await expect.poll(() => page.evaluate(() => window.__cspViolations.map((line) => line.split(' ')[0]).sort())).toEqual(blocked);
    expect(await page.evaluate(() => window.__cspViolations.join('\n'))).not.toContain(ASSET_ORIGIN);
    await expect.poll(() => backend.cspReports().map((report) => report['effective-directive']).sort()).toEqual(blocked);
  } finally {
    await backend.close();
  }
});
