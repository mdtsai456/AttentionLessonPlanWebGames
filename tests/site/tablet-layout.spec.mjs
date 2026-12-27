// 平板（橫放、直放）與電腦：可點的東西夠大、不互相蓋住、不超出畫面，字不會小到看不清楚。
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, loginAs } from '../support/helpers.mjs';

const SIZES = { 平板橫放: [1024, 768], 平板直放: [768, 1024], 電腦: [1280, 800] };
const PAGES = [
  ['Select/index.html', STUDENT], ['Select/index.html', DOUBLE],
  ...['DCCS', 'DAT', 'EFT', 'TGame', 'IM'].map((game) => [`${game}/tutorial.html`, STUDENT]),
  ...['DAT', 'EFT', 'TGame'].flatMap((game) => [[`${game}/single.html`, STUDENT], [`${game}/double.html`, DOUBLE]]),
];

/** root 給了就只看它裡面，例如蓋在遊戲上面的結果畫面。 */
function problems(root = 'body') {
  const roots = [...document.querySelectorAll(root)];
  const visible = (el) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility === 'visible';
  };
  const name = (el) => el.getAttribute('aria-label') || el.textContent.trim().slice(0, 12) || el.className;
  const buttons = roots.flatMap((el) => [...el.querySelectorAll('button, a[href]')]).filter(visible);
  const found = [];
  for (const el of buttons) {
    const { width, height, left, right, top, bottom } = el.getBoundingClientRect();
    if (width < 43.5 || height < 43.5) found.push(`太小：${name(el)} ${Math.round(width)}x${Math.round(height)}`);
    if (left < -1 || top < -1 || right > innerWidth + 1 || bottom > innerHeight + 1) found.push(`超出畫面：${name(el)}`);
  }
  for (const [index, a] of buttons.entries()) for (const b of buttons.slice(index + 1)) {
    const p = a.getBoundingClientRect();
    const q = b.getBoundingClientRect();
    if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1
      && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1) found.push(`重疊：${name(a)}／${name(b)}`);
  }
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const el = texts.currentNode.parentElement;
    if (!roots.some((area) => area.contains(el))) continue;
    const text = texts.currentNode.textContent.trim();
    // 進度條上的勾是圖示，不是要讀的字。
    if (!text || !visible(el) || el.matches('script, style, .progress-mark')) continue;
    const size = parseFloat(getComputedStyle(el).fontSize);
    if (size < 11.9) found.push(`字太小：${text.slice(0, 12)} ${size.toFixed(1)}px`);
  }
  return found;
}

for (const [label, [width, height]] of Object.entries(SIZES)) {
  for (const [url, identity] of PAGES) {
    test(`${label} ${url}${identity === DOUBLE ? '（雙人）' : ''}：按鈕夠大、不重疊，字看得清楚`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await loginAs(page, identity);
      await page.goto(url);
      await expect(page.locator('html')).not.toHaveCSS('visibility', 'hidden');
      await expect(page.locator('button:visible, a[href]:visible').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expect.poll(() => page.evaluate(problems)).toEqual([]);
    });
  }
}

for (const [width, height] of [[844, 390], [800, 600], [768, 1024]]) {
  test(`說明頁 ${width}x${height}：操作示範不超出畫面上緣，也不蓋到標題`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await loginAs(page, STUDENT);
    await page.goto('EFT/tutorial.html');
    const demo = await page.locator('.demo').boundingBox();
    const title = await page.locator('h1').boundingBox();
    expect(demo.width).toBeGreaterThan(100);
    expect(demo.y).toBeGreaterThanOrEqual(0);
    expect(demo.y + demo.height).toBeLessThanOrEqual(title.y);
  });
}

// 結果畫面要打完六關才出現，這裡直接打開、填上分數，只看版面。
const RESULTS = '[data-ui="results"], #result';
for (const [label, [width, height]] of Object.entries(SIZES)) {
  for (const game of ['DAT', 'EFT', 'TGame', 'IM']) for (const mode of game === 'IM' ? ['single'] : ['single', 'double']) {
    test(`${label} ${game}/${mode}.html 的結果畫面：按鈕夠大、不重疊，字看得清楚`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await loginAs(page, mode === 'double' ? DOUBLE : STUDENT);
      await page.goto(`${game}/${mode}.html?mode=game`);
      await page.waitForLoadState('networkidle');
      await page.evaluate((selector) => {
        for (const result of document.querySelectorAll(selector)) {
          result.hidden = false;
          result.classList.remove('is-hidden'); // IM 用 class
          for (const el of result.querySelectorAll('strong, [data-ui], .result-score')) if (!el.children.length && !el.textContent) el.textContent = '88 分';
        }
      }, RESULTS);
      await expect(page.locator(RESULTS).getByRole('button', { name: '再玩一次' }).first()).toBeVisible();
      await expect.poll(() => page.evaluate(problems, RESULTS)).toEqual([]);
    });
  }
}

test('手機大小的畫面在選遊戲頁提示換大螢幕，平板與電腦不顯示', async ({ page }) => {
  await loginAs(page, STUDENT);
  for (const [width, height, shown] of [[390, 844, true], [844, 390, true], [768, 1024, false], [1280, 800, false]]) {
    await page.setViewportSize({ width, height });
    await page.goto('Select/index.html');
    await expect(page.locator('#game-list button').first()).toBeAttached();
    await expect(page.locator('.small-screen')).toBeVisible({ visible: shown });
  }
});

test('橫拿的手機高度放不下選單時可以捲到最後一個按鈕', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await loginAs(page, STUDENT);
  await page.goto('Select/index.html');
  await page.locator('#enter-btn').scrollIntoViewIfNeeded();
  await expect(page.locator('#enter-btn')).toBeInViewport({ ratio: 1 });
});
