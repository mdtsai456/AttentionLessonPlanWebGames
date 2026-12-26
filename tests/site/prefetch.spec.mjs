// 登入頁先抓選遊戲頁、選遊戲頁先抓說明頁與選中的遊戲、說明頁先抓遊戲（shared/prefetch.js）。
import { expect, test } from '@playwright/test';
import { DOUBLE, STUDENT, loginAs, waitForPageScripts } from '../support/helpers.mjs';

/** 記下每個請求的路徑，不含查詢字串。 */
function track(page) {
  const paths = [];
  page.on('request', (request) => paths.push(new URL(request.url()).pathname));
  return paths;
}

test('登入頁閒下來就先抓選遊戲頁；選老師時改抓老師平台', async ({ page }) => {
  const paths = track(page);
  await page.goto('Home/index.html');
  await expect.poll(() => paths).toEqual(expect.arrayContaining(['/Select/index.html', '/Select/app.js', '/Select/style.css']));
  expect(paths.some((path) => path.startsWith('/shared/posters/'))).toBe(true);
  expect(paths).not.toContain('/Teacher_platform/app.js');
  await page.click('[data-role="teacher"]');
  await expect.poll(() => paths).toContain('/Teacher_platform/app.js');
});

test('選遊戲頁先抓說明頁；選了哪一款才抓那一款，照登入的模式', async ({ page }) => {
  await loginAs(page, DOUBLE);
  const paths = track(page);
  await page.goto('Select/index.html');
  await waitForPageScripts(page);
  await expect.poll(() => paths).toEqual(expect.arrayContaining(['/DAT/tutorial.html', '/shared/tutorial.css']));
  expect(paths.filter((path) => /\/(single|double)\.html$/.test(path))).toEqual([]);
  await page.locator('[data-game-list="1"] [data-select-game="DAT"]').click();
  await expect.poll(() => paths).toEqual(expect.arrayContaining(['/DAT/double.html', '/DAT/assets/background-double.webp']));
  expect(paths).not.toContain('/DAT/single.html');
  expect(paths).not.toContain('/EFT/double.html');
});

test('說明頁先抓遊戲的腳本與開局的圖，但不執行；使用者開省流量時不抓', async ({ page }) => {
  await loginAs(page, STUDENT);
  const paths = track(page);
  await page.goto('EFT/tutorial.html');
  await expect.poll(() => paths).toEqual(expect.arrayContaining(['/EFT/single.html', '/shared/eft-player.js', '/EFT/assets/background.webp']));
  expect(await page.evaluate(() => typeof window.WebGameRuntime)).toBe('undefined');

  await page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } }));
  paths.length = 0;
  await page.reload();
  await waitForPageScripts(page);
  await page.waitForTimeout(500);
  expect(paths).not.toContain('/EFT/single.html');
});

// 再問一次的請求被換頁中斷的話，Chrome 會丟掉那份快取，再次造訪反而要整份重抓。
test('快取裡已經有的檔案不再發請求', async ({ page }) => {
  await loginAs(page, STUDENT);
  const transferred = () => page.evaluate(() => performance.getEntriesByType('resource')
    .filter(({ name, responseEnd }) => name.endsWith('/EFT/assets/background.webp') && responseEnd > 0)
    .map(({ transferSize }) => transferSize));
  await page.goto('EFT/tutorial.html');
  await expect.poll(transferred).toHaveLength(1);
  expect((await transferred())[0]).toBeGreaterThan(0);
  await page.goto('EFT/tutorial.html');
  await expect.poll(transferred).toEqual([0]);
});

/** 腳本都試過了。不用 waitForPageScripts：它要每一支都載到。 */
const scriptsTried = (page) => page.waitForFunction(() => document.documentElement.style.visibility !== 'hidden'
  && !document.querySelector('script[type="application/x-webgame-script"]'));

// 這兩支只用來加速（data-optional）：載不到時不能像其他腳本一樣把學生導回登入頁。
for (const blocked of ['prefetch.js', 'tutorial.js']) {
  for (const game of ['DAT', 'DCCS', 'EFT', 'IM', 'TGame']) {
    test(`${game} 說明頁載不到 ${blocked}：留在說明頁`, async ({ page }) => {
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route(`**/shared/${blocked}*`, (route) => route.abort());
      await loginAs(page, STUDENT);
      await page.goto(`${game}/tutorial.html`);
      await scriptsTried(page);
      await page.waitForTimeout(300);
      expect(new URL(page.url()).pathname).toBe(`/${game}/tutorial.html`);
      await expect(page.locator('a.btn-green:visible')).toBeVisible();
      expect(errors).toEqual([]);
    });
  }
}

test('選遊戲頁載不到 prefetch.js：照樣能選遊戲、進說明頁', async ({ page }) => {
  await page.route('**/shared/prefetch.js*', (route) => route.abort());
  await loginAs(page, STUDENT);
  await page.goto('Select/index.html');
  await scriptsTried(page);
  await page.locator('[data-select-game="DAT"]').first().click();
  await page.locator('#enter-btn').click();
  await expect(page).toHaveURL(/DAT\/tutorial\.html/);
});
