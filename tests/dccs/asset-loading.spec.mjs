// 圖片載入（單人與雙人）：走五款遊戲共用的等待畫面（shared/image-wait.js）。
// 進度、載入失敗自動重試、重試後仍失敗的「重新載入」、連線卡住時一直等。
// 圖片請求由 page.route 攔截，決定要正常回應、失敗還是永遠不回應。

import { paintedColors } from '../support/helpers.mjs';
import { QUERY, gameScreen, setup, expect, test } from './helpers.mjs';

const GAMES = [
  { mode: 'single', path: '/DCCS/single.html' },
  { mode: 'double', path: '/DCCS/double.html' },
];

// 攔截的圖：賽道背景，載完後由 css 畫在畫布底下。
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
 * 攔截某張圖，數它被要了幾次：重試用同一個網址，第 n 次請求就是第 n 次嘗試（從 0 起算）。
 * 開局的圖只有等待畫面會發請求（css 等載完才引用，瀏覽器直接用載好的那張），所以次數是固定的。
 * fail(n) 回傳 true 的那次用 how 處理（'abort' 或 'hang'），其餘正常回應。
 */
async function interceptImage(page, pattern, { fail = () => true, how = 'abort' } = {}) {
  const state = { requests: 0, held: [] };
  await page.route(pattern, async (route) => {
    const attempt = state.requests;
    state.requests += 1;
    if (!fail(attempt)) return route.continue();
    if (how === 'hang') return state.held.push(route); // 不回應，模擬連線停住
    return route.abort('connectionfailed');
  });
  return state;
}

/** 賽道背景真的畫在畫布底下。 */
async function expectBackgroundPainted(page) {
  expect((await paintedColors(page, '.dccs-canvas')).length).toBeGreaterThan(1);
}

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
      const state = await interceptImage(page, IMAGE, { fail: (attempt) => attempt === 0 });

      await open(page, `${path}${QUERY}`);

      await expectLoaded(page);
      expect(state.requests).toBe(2);
      expect(pageErrors).toEqual([]);
      await expectBackgroundPainted(page);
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
      // 只用鍵盤也能直接按 Enter 重來。
      await expect(reloadButton(page)).toBeFocused();
      await expect(gameScreen(page, 'level')).toBeHidden();
      expect(state.requests).toBe(3);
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
      const failed = state.requests;
      online = true;
      await reloadButton(page).click();

      await expectLoaded(page);
      expect(state.requests).toBeGreaterThan(failed);
    });
  });
}

// 連線卡住（請求送出後一直沒有回應）和「網路慢」從單張圖看不出差別，所以看整體：
// 還有圖陸續載完就只是慢，繼續等；15 秒內一張都沒載完才當成卡住，替還沒載完的圖各多開一條連線。
test('單人：連線卡住 15 秒，自動重試那張圖，不用按任何東西就開局', async ({ page }) => {
  await setup(page, 'single');
  const state = await interceptImage(page, IMAGE, { how: 'hang', fail: (attempt) => attempt === 0 });
  await page.clock.install();

  await open(page, `${GAMES[0].path}${QUERY}`);
  await expect(waiting(page)).toContainText(/正在載入圖片…（19／20）/, { timeout: 30_000 });

  await page.clock.fastForward(10_000);
  expect(state.requests).toBe(1);

  await page.clock.fastForward(6_000);
  await expectLoaded(page);
  expect(state.requests).toBe(2);
  await expectBackgroundPainted(page);
});

test('單人：別的圖還在陸續載完就不算卡住，從最後一張載完起算 15 秒才重試', async ({ page }) => {
  await setup(page, 'single');
  const state = await interceptImage(page, IMAGE, { how: 'hang', fail: (attempt) => attempt === 0 });
  const slow = await interceptImage(page, /\/DCCS\/assets\/shape\/[^/]*%2010\.webp/, { how: 'hang' });
  await page.clock.install();

  await open(page, `${GAMES[0].path}${QUERY}`);
  await expect(waiting(page)).toContainText(/正在載入圖片…（18／20）/, { timeout: 30_000 });

  // 第 10 秒有一張慢的圖載完。
  await page.clock.fastForward(10_000);
  slow.held.splice(0).forEach((route) => route.continue());
  await expect(waiting(page)).toContainText(/正在載入圖片…（19／20）/);

  // 開始等已經 20 秒，但離上一張載完才 10 秒：不重試。
  await page.clock.fastForward(10_000);
  expect(state.requests).toBe(1);
  expect(slow.requests).toBe(1);

  await page.clock.fastForward(6_000);
  await expectLoaded(page);
  expect(state.requests).toBe(2);
});

test('單人：重試也一直沒有回應時一直等，不當成失敗；每張圖最多重試 2 次，圖來了就開局', async ({ page }) => {
  await setup(page, 'single');
  const state = await interceptImage(page, IMAGE, { how: 'hang' });
  await page.clock.install();

  await open(page, `${GAMES[0].path}${QUERY}`);
  await expect(waiting(page)).toContainText(/正在載入圖片…（19／20）/, { timeout: 30_000 });
  await expect(reloadButton(page)).toBeHidden();

  // 舊版每張圖等 15 秒、重試一次，約 30 秒後顯示錯誤。
  // fastForward 一次只觸發到期的計時器各一次；用 runFor 讓每 15 秒一輪的檢查都跑到。
  await page.clock.runFor(120_000);
  await expect(waiting(page)).toContainText('網路比較慢，請再稍等一下。');
  await expect(waiting(page)).not.toContainText('圖片載入失敗');
  await expect(reloadButton(page)).toBeVisible();
  await expect(backButton(page)).toBeVisible();
  expect(state.requests).toBe(3);

  // 前兩次卡住的請求重試時已經放掉，還在等的是最後一次。
  state.held.at(-1).continue();
  await expectLoaded(page);
});

// 關卡資料（manifest）不是圖片：讀不到或內容不對時不能說是圖片載入失敗。
// 讀不到也可能只是斷網（賽道攔截要先讀到它才會去要圖片），所以還是請學生先確認網路，再不行才找老師。
for (const { name, response } of [
  { name: '讀不到（伺服器錯誤）', response: { status: 500, body: '' } },
  { name: '內容不對', response: { status: 200, contentType: 'application/json', body: '{"categories":[{}]}' } },
]) {
  test(`單人：關卡資料（manifest）${name}，顯示「遊戲資料載入失敗」，可以重新載入或返回選遊戲`, async ({ page }) => {
    const { pageErrors } = await setup(page, 'single');
    await page.route('**/DCCS/manifest.json*', (route) => route.fulfill(response));

    await open(page, `${GAMES[0].path}${QUERY}`);

    await expect(waiting(page)).toContainText('遊戲資料載入失敗，請確認網路連線後按「重新載入」。', { timeout: 30_000 });
    await expect(waiting(page)).toContainText('告訴老師');
    await expect(waiting(page)).not.toContainText('圖片載入失敗');
    await expect(reloadButton(page)).toBeVisible();
    await expect(backButton(page)).toBeVisible();
    await expect(gameScreen(page, 'level')).toBeHidden();
    // 沒有漏接的 promise rejection。
    expect(pageErrors).toEqual([]);
  });
}
