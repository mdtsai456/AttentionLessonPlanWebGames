// 圖片載入（單人與雙人）：走五款遊戲共用的等待畫面（shared/image-wait.js）。
// 進度、載入失敗自動重試、重試後仍失敗的「重新載入」、連線卡住時一直等。
// 圖片請求由 page.route 攔截，決定要正常回應、失敗還是永遠不回應。

import { QUERY, gameScreen, setup, expect, test } from './helpers.mjs';

const GAMES = [
  { mode: 'single', path: '/DCCS/single.html' },
  { mode: 'double', path: '/DCCS/double.html' },
];

// 攔截的圖。單人畫成背景，雙人照樣預載（雙人頁的背景是 css 的同一張）。
const IMAGE = '**/DCCS/assets/Single.webp*';

const waiting = (page) => page.locator('.webgame-image-wait');
const reloadButton = (page) => waiting(page).getByRole('button', { name: '重新載入' });
const backButton = (page) => waiting(page).getByRole('button', { name: '返回選遊戲' });

/**
 * 只等 HTML 載入：瀏覽器會等所有圖片請求結束才觸發 load 事件，
 * 圖片卡住時 page.goto 預設的 waitUntil: 'load' 會跟著卡住，量不到載入中的畫面。
 */
const open = (page, url) => page.goto(url, { waitUntil: 'domcontentloaded' });

/** 載入完成：出現開始畫面，等待畫面已消失。 */
async function expectLoaded(page) {
  await expect(gameScreen(page, 'level')).toBeVisible({ timeout: 30_000 });
  await expect(waiting(page)).toHaveCount(0);
}

/**
 * 攔截某張圖，記下每次請求是第幾次嘗試：遊戲重試時網址會加 ?retry=1、?retry=2，第一次沒有，記成 0。
 * fail(retry) 回傳 true 的那次用 how 處理（'abort' 或 'hang'），其餘正常回應。
 * 依「第幾次嘗試」決定成敗，不依請求總數：雙人頁的 css 也用同一張圖，總數不固定。
 */
async function interceptImage(page, pattern, { fail = () => true, how = 'abort' } = {}) {
  const state = { tries: [], held: [] };
  await page.route(pattern, async (route) => {
    const retry = Number(new URL(route.request().url()).searchParams.get('retry') ?? 0);
    state.tries.push(retry);
    if (!fail(retry)) return route.continue();
    if (how === 'hang') return state.held.push(route); // 不回應，模擬連線停住
    return route.abort('connectionfailed');
  });
  return state;
}

/** 出現過哪幾次嘗試（去重、排序）：[0, 1] 代表第一次失敗後重試了一次，沒有再試第二次。 */
const triesSeen = (state) => [...new Set(state.tries)].sort();

for (const { mode, path } of GAMES) {
  test.describe(`${mode} 圖片載入`, () => {
    test('載入中顯示進度（已載入張數／總張數），載入時按得到離開', async ({ page }) => {
      await setup(page, mode);
      // 讓一張圖晚一點回應，才看得到進度停在中間。
      const state = await interceptImage(page, IMAGE, { how: 'hang' });

      await open(page, `${path}${QUERY}`);

      await expect(waiting(page)).toContainText(/正在載入圖片…（19／20）/, { timeout: 30_000 });
      await page.locator('#leave-btn').click();
      await expect(page.locator('.webgame-leave-confirm')).toBeVisible();
      await page.keyboard.press('Escape');

      state.held.splice(0).forEach((route) => route.continue());
      await expectLoaded(page);
    });

    test('第一次載入失敗會自動重試，學生不會看到錯誤', async ({ page }) => {
      const { pageErrors } = await setup(page, mode);
      const state = await interceptImage(page, IMAGE, { fail: (retry) => retry === 0 });

      await open(page, `${path}${QUERY}`);

      await expectLoaded(page);
      expect(triesSeen(state)).toEqual([0, 1]);
      expect(pageErrors).toEqual([]);
    });

    test('重試後仍失敗：顯示中文錯誤、「重新載入」與「返回選遊戲」，主控台記錄是哪個檔案', async ({ page }) => {
      const { pageErrors } = await setup(page, mode);
      const consoleErrors = [];
      page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
      const state = await interceptImage(page, IMAGE);

      await open(page, `${path}${QUERY}`);

      await expect(waiting(page)).toContainText('圖片載入失敗，請確認網路連線後按「重新載入」。', { timeout: 30_000 });
      await expect(reloadButton(page)).toBeVisible();
      await expect(backButton(page)).toBeVisible();
      await expect(gameScreen(page, 'level')).toBeHidden();
      expect(triesSeen(state)).toEqual([0, 1, 2]);
      expect(consoleErrors.some((text) => /Single\.webp/.test(text))).toBe(true);
      expect(pageErrors).toEqual([]);
    });

    test('按「重新載入」後網路恢復，就能正常進入遊戲', async ({ page }) => {
      await setup(page, mode);
      // 按「重新載入」之前一律失敗（第一次 + 自動重試），之後恢復。
      let online = false;
      const state = await interceptImage(page, IMAGE, { fail: () => !online });

      await open(page, `${path}${QUERY}`);
      await expect(reloadButton(page)).toBeVisible({ timeout: 30_000 });
      const failed = state.tries.length;
      online = true;
      await reloadButton(page).click();

      await expectLoaded(page);
      expect(state.tries.length).toBeGreaterThan(failed);
    });
  });
}

test('單人：圖片一直沒有回應（連線卡住）時一直等，不當成失敗；15 秒後多出「重新載入」，圖來了就開局', async ({ page }) => {
  await setup(page, 'single');
  const state = await interceptImage(page, IMAGE, { how: 'hang' });
  await page.clock.install();

  await open(page, `${GAMES[0].path}${QUERY}`);
  await expect(waiting(page)).toContainText(/正在載入圖片…（19／20）/, { timeout: 30_000 });
  await expect(reloadButton(page)).toBeHidden();

  // 舊版每張圖等 15 秒、重試一次，約 30 秒後顯示錯誤。
  await page.clock.fastForward(60_000);
  await expect(waiting(page)).toContainText('網路比較慢，請再稍等一下。');
  await expect(waiting(page)).not.toContainText('圖片載入失敗');
  await expect(reloadButton(page)).toBeVisible();
  await expect(backButton(page)).toBeVisible();
  expect(triesSeen(state)).toEqual([0]);

  state.held.splice(0).forEach((route) => route.continue());
  await expectLoaded(page);
});

test('單人：讀不到關卡資料（manifest）也顯示錯誤與「重新載入」', async ({ page }) => {
  await setup(page, 'single');
  await page.route('**/DCCS/manifest.json*', (route) => route.fulfill({ status: 500, body: '' }));

  await open(page, `${GAMES[0].path}${QUERY}`);

  await expect(waiting(page)).toContainText('圖片載入失敗', { timeout: 30_000 });
  await expect(reloadButton(page)).toBeVisible();
  await expect(gameScreen(page, 'level')).toBeHidden();
});
