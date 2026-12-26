// shared/image-wait.js：五款遊戲都要等開局用的圖全部載完才開局，慢也不能先開始計時；
// 第一次請求失敗或卡住會自動重試，開局後畫面上就是載好的那張圖。
// 賽道攔截的在 tests/dccs/asset-loading.spec.mjs，勇闖迷宮的物品圖在 tests/tgame/images.spec.mjs。
import { test, expect } from '@playwright/test';
import { ASSET_ORIGIN } from '../support/csp.mjs';
import { DOUBLE, STUDENT, loginAs, paintedColors } from '../support/helpers.mjs';
import { SITE_ROOT } from '../support/site.mjs';

/** 攔住符合 pattern 的請求，直到呼叫回傳的 release() 才放行。 */
async function holdRequests(page, pattern) {
  const held = [];
  let released = false;
  await page.route(pattern, (route) => {
    if (released) route.continue();
    else held.push(route);
  });
  return {
    count: () => held.length,
    release() {
      released = true;
      held.splice(0).forEach((route) => route.continue());
    },
  };
}

const overlay = (page) => page.locator('.webgame-image-wait');
// 漂浮泡泡、勇闖迷宮圖載完後停在開始畫面。
const pressStart = (page) => page.getByRole('button', { name: '開始', exact: true }).click();

for (const game of [
  { name: 'EFT_single', session: STUDENT, path: 'EFT/single.html', field: '[data-ui="bubble-field"] .bubble', remaining: '[data-ui="remaining"]' },
  { name: 'EFT_double', session: DOUBLE, path: 'EFT/double.html', field: '.player-1 [data-ui="bubble-field"] .bubble', remaining: '.player-1 [data-ui="remaining"]' },
]) {
  test(`${game.name}：泡泡圖還沒載完不開局，載完按「開始」才出第一題`, async ({ page }) => {
    const bubble = await holdRequests(page, '**/assets/arrow/%E7%A9%BA%E6%B3%A1%E6%B3%A1.webp*');
    // 學生素材清單由測試伺服器的 /api/assets/me 立刻回空清單（server.mjs），不必等逾時。
    await loginAs(page, game.session);
    await page.goto(game.path, { waitUntil: 'domcontentloaded' });

    await expect(overlay(page)).toContainText('正在載入圖片');
    await expect.poll(bubble.count).toBeGreaterThan(0);
    // 超過舊版的 5 秒逾時仍不開局。
    await page.waitForTimeout(6000);
    await expect(page.locator(game.field)).toHaveCount(0);
    const remainingBefore = await page.locator(game.remaining).textContent();

    bubble.release();
    await expect(overlay(page)).toHaveCount(0);
    await pressStart(page);
    await expect(page.locator(game.field)).toHaveCount(3);
    // 計時是按「開始」才起算：剩餘秒數從 60 起算。
    await expect(page.locator(game.remaining)).toContainText('60 秒');
    expect(remainingBefore).toBeTruthy();
  });
}

test('EFT_single：圖片載入失敗，重試後顯示錯誤與「重新載入」，不開局', async ({ page }) => {
  await page.route('**/assets/arrow/%E7%A9%BA%E6%B3%A1%E6%B3%A1.webp*', (route) => route.fulfill({ status: 404, body: '' }));
  await loginAs(page, STUDENT);
  await page.goto('EFT/single.html', { waitUntil: 'domcontentloaded' });

  await expect(overlay(page)).toContainText('圖片載入失敗', { timeout: 10000 });
  await expect(overlay(page).getByRole('button', { name: '重新載入' })).toBeVisible();
  await expect(overlay(page).getByRole('button', { name: '返回選遊戲' })).toBeVisible();
  await expect(page.locator('[data-ui="bubble-field"] .bubble')).toHaveCount(0);
});

test('IM_single：房間圖還沒載完不開局，載完才出題目卡', async ({ page }) => {
  const scene = await holdRequests(page, '**/IM/img/scene/kitchen.webp*');
  await loginAs(page, STUDENT);
  await page.goto('IM/single.html', { waitUntil: 'domcontentloaded' });

  await expect(overlay(page)).toContainText('正在載入圖片');
  await expect.poll(scene.count).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  await expect(page.locator('#start-stage-btn')).toBeHidden();

  // 載入期間「離開」仍按得到。
  await page.locator('#leave-btn').click();
  await expect(page.locator('.webgame-leave-confirm')).toBeVisible();
  await page.keyboard.press('Escape');

  scene.release();
  await expect(overlay(page)).toHaveCount(0);
  await expect(page.locator('#start-stage-btn')).toBeVisible();
  await expect(page.locator('#timer-box')).toHaveText('60 秒');
});

// 動物追擊令、勇闖迷宮原本等幾秒（5、8 秒）就先開始；現在和上面兩款一樣等到載完。
// 用假時鐘快轉超過舊的秒數，不必真的等。
for (const game of [
  { name: 'DAT_single', session: STUDENT, path: 'DAT/single.html', image: '**/DAT/assets/crosshair.webp*', started: '[data-ui="field"][data-mode="game"]', count: 1 },
  { name: 'DAT_double', session: DOUBLE, path: 'DAT/double.html', image: '**/DAT/assets/crosshair.webp*', started: '[data-ui="field"][data-mode="game"]', count: 2 },
  { name: 'TGame_single', session: STUDENT, path: 'TGame/single.html', image: '**/TGame/img/TGameBack.webp*', started: '.item-left[src]', count: 1 },
  { name: 'TGame_double', session: DOUBLE, path: 'TGame/double.html', image: '**/TGame/img/TGameBack.webp*', started: '.item-left[src]', count: 2 },
]) {
  test(`${game.name}：開局的圖還沒載完不開局，等再久也一樣；載入時按得到離開，載完才開始`, async ({ page }) => {
    const held = await holdRequests(page, game.image);
    await loginAs(page, game.session);
    await page.clock.install();
    await page.goto(game.path, { waitUntil: 'domcontentloaded' });

    await expect(overlay(page)).toContainText('正在');
    // 載入中的說明只有等待畫面那一份，底下的場景不另外寫一句。
    await expect(page.getByText('載入中')).toHaveCount(1);
    await expect.poll(held.count).toBeGreaterThan(0);
    await page.clock.fastForward(12_000);
    await expect(overlay(page)).toBeVisible();
    await expect(page.locator(game.started)).toHaveCount(0);

    await page.locator('#leave-btn').click();
    await expect(page.locator('.webgame-leave-confirm')).toBeVisible();
    await page.keyboard.press('Escape');

    held.release();
    await expect(overlay(page)).toHaveCount(0);
    if (!game.path.startsWith('DAT')) await pressStart(page);
    await expect(page.locator(game.started)).toHaveCount(game.count);
  });

  test(`${game.name}：開局的圖載入失敗，重試後顯示錯誤與「重新載入」，不開局`, async ({ page }) => {
    await page.route(game.image, (route) => route.fulfill({ status: 404, body: '' }));
    await loginAs(page, game.session);
    await page.goto(game.path, { waitUntil: 'domcontentloaded' });

    await expect(overlay(page)).toContainText('圖片載入失敗', { timeout: 10000 });
    await expect(overlay(page).getByRole('button', { name: '重新載入' })).toBeVisible();
    await expect(page.locator(game.started)).toHaveCount(0);
  });
}

// 重試用同一個網址，等待畫面結束時載好的就是頁面要顯示的那一張：
// HTML、CSS 不另外引用開局的圖（不然頁面自己那次請求失敗就缺圖，卡住的請求也放不掉）。
const shownAsImage = (selector) => async (page) => {
  await expect.poll(() => page.locator(selector).evaluateAll(
    (images) => images.length > 0 && images.every((image) => image.complete && image.naturalWidth > 0)
  )).toBe(true);
};
const shownAsBackground = (selector) => async (page) => {
  expect((await paintedColors(page, selector)).length).toBeGreaterThan(1);
};
const DAT_STARTED = '[data-ui="field"][data-mode="game"]';

for (const game of [
  { name: 'DAT_single 準心', session: STUDENT, path: 'DAT/single.html', image: '**/DAT/assets/crosshair.webp*', started: DAT_STARTED, shown: shownAsImage('.crosshair') },
  { name: 'DAT_double 準心', session: DOUBLE, path: 'DAT/double.html', image: '**/DAT/assets/crosshair.webp*', started: DAT_STARTED, shown: shownAsImage('.crosshair') },
  { name: 'DAT_single 內建兔子', session: STUDENT, path: 'DAT/single.html', image: '**/DAT/assets/animals/rabbit.webp*', started: DAT_STARTED, shown: shownAsImage('.animal-image') },
  { name: 'DAT_single 背景', session: STUDENT, path: 'DAT/single.html', image: '**/DAT/assets/background.webp*', started: DAT_STARTED, shown: shownAsBackground('.game') },
  { name: 'DAT_double 背景', session: DOUBLE, path: 'DAT/double.html', image: '**/DAT/assets/background-double.webp*', started: DAT_STARTED, shown: shownAsBackground('.game') },
  { name: 'TGame_single 角色', session: STUDENT, path: 'TGame/single.html', image: '**/TGame/img/player1-back.webp*', started: '.item-left[src]', shown: shownAsBackground('.player .sprite') },
  { name: 'TGame_single 場景', session: STUDENT, path: 'TGame/single.html', image: '**/TGame/img/TGameBack.webp*', started: '.item-left[src]', shown: shownAsBackground('.bg[data-bg="back"]') },
  { name: 'TGame_double 場景', session: DOUBLE, path: 'TGame/double.html', image: '**/TGame/img/TGameBack.webp*', started: '.item-left[src]', shown: shownAsBackground('.bg[data-bg="back"]') },
  { name: 'EFT_single 泡泡', session: STUDENT, path: 'EFT/single.html', image: '**/assets/arrow/%E7%A9%BA%E6%B3%A1%E6%B3%A1.webp*', started: '[data-ui="bubble-field"] .bubble', shown: shownAsImage('[data-ui="bubble-field"] .bubble img') },
  { name: 'EFT_single 背景', session: STUDENT, path: 'EFT/single.html', image: '**/EFT/assets/background.webp*', started: '[data-ui="bubble-field"] .bubble', shown: shownAsBackground('.game') },
  { name: 'EFT_double 背景', session: DOUBLE, path: 'EFT/double.html', image: '**/EFT/assets/background.webp*', started: '.player-1 [data-ui="bubble-field"] .bubble', shown: shownAsBackground('.player-1') },
  { name: 'IM_single 房間', session: STUDENT, path: 'IM/single.html', image: '**/IM/img/scene/kitchen.webp*', started: '#start-stage-btn', shown: async () => {} },
  { name: 'IM_single 角色', session: STUDENT, path: 'IM/single.html', image: '**/IM/img/player.webp*', started: '#start-stage-btn', shown: shownAsBackground('#player-sprite') },
  { name: 'IM_single 背包', session: STUDENT, path: 'IM/single.html', image: '**/IM/img/backbag.webp*', started: '#start-stage-btn', shown: shownAsImage('.backpack-art') },
]) {
  for (const { how, label } of [{ how: 'abort', label: '失敗' }, { how: 'hang', label: '卡住沒有回應' }]) {
    test(`${game.name}：第一次請求${label}，自動重試後開局，畫面上是載好的圖`, async ({ page }) => {
      let requests = 0;
      await page.route(game.image, (route) => {
        requests += 1;
        if (requests > 1) return route.continue();
        // 卡住：不回應，請求一直掛著。
        return how === 'abort' ? route.abort('connectionfailed') : undefined;
      });
      await loginAs(page, game.session);
      await page.clock.install();
      await page.goto(game.path, { waitUntil: 'domcontentloaded' });

      await expect.poll(() => requests).toBeGreaterThan(0);
      // 卡住要等 15 秒沒有任何一張載完才重試；失敗 1 秒後就重試，不必快轉。
      if (how === 'hang') {
        await expect(overlay(page)).toBeVisible();
        await page.waitForTimeout(500);
        await page.clock.fastForward(16_000);
      }

      if (/^(EFT|TGame)/.test(game.path)) await pressStart(page);
      await expect(page.locator(game.started).first()).toBeVisible({ timeout: 15_000 });
      await expect(overlay(page)).toHaveCount(0);
      await game.shown(page);
    });
  }
}

// 過關、中場畫面的背景（shared/ui.css 等）不是開局要用的圖：開局的圖載完後先抓好，
// 第一次過關時才不會只看到底色；抓不到也不擋開局。
// 登入（loginAs）會先開首頁，首頁自己也用這張圖：攔截要在登入之後才裝，數到的才是遊戲頁的請求。
const BACKDROP = '**/Home/img/HomeBack.webp*';

test('IM_single：開局的圖載完後先抓好過關畫面的背景，第一次失敗會再試', async ({ page }) => {
  await loginAs(page, STUDENT);
  let requests = 0;
  await page.route(BACKDROP, (route) => {
    requests += 1;
    return requests === 1 ? route.abort('connectionfailed') : route.continue();
  });
  await page.goto('IM/single.html', { waitUntil: 'domcontentloaded' });

  await expect(page.locator('#start-stage-btn')).toBeVisible();
  await expect.poll(() => requests).toBe(2);
});

test('IM_single：開局的圖還沒載完不去抓過關畫面的背景，不和它們搶頻寬', async ({ page }) => {
  await loginAs(page, STUDENT);
  let requests = 0;
  await page.route(BACKDROP, (route) => {
    requests += 1;
    return route.continue();
  });
  const scene = await holdRequests(page, '**/IM/img/scene/kitchen.webp*');
  await page.goto('IM/single.html', { waitUntil: 'domcontentloaded' });

  await expect(overlay(page)).toContainText('正在載入圖片');
  await expect.poll(scene.count).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  expect(requests).toBe(0);

  scene.release();
  await expect(page.locator('#start-stage-btn')).toBeVisible();
  await expect.poll(() => requests).toBe(1);
});

test('IM_single：過關畫面的背景抓不到不擋開局', async ({ page }) => {
  await loginAs(page, STUDENT);
  await page.route(BACKDROP, (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto('IM/single.html', { waitUntil: 'domcontentloaded' });

  await expect(page.locator('#start-stage-btn')).toBeVisible();
  await expect(overlay(page)).toHaveCount(0);
});

// 沒人拿著的圖會被瀏覽器回收：升級後才用到的箭頭得再向伺服器要一次，那時題目已經在計時。
// 圖還留著時，同一個網址的新 <img> 一設好 src 就是載完的（complete）。
test('EFT_single：開局載好、還沒用到的箭頭與上傳圖，記憶體回收後仍留著', async ({ page }) => {
  const upload = `${ASSET_ORIGIN}/arrow.webp`;
  await page.route(upload, (route) => route.fulfill({ path: `${SITE_ROOT}/EFT/assets/arrow/箭頭03.webp`, headers: { 'Cache-Control': 'no-cache' } }));
  let files = [];
  await page.route('**/api/assets/me', (route) => route.fulfill({ json: { EFT: { assets: { files } } } }));
  await loginAs(page, STUDENT);
  for (const [uploaded, later] of [[[], ['01', '02', '03'].map((n) => `assets/arrow/箭頭${n}.webp`)], [[upload], [upload]]]) {
    files = uploaded;
    await page.goto('EFT/single.html');
    await expect(page.locator('html')).toHaveClass(/webgame-images-ready/);
    for (let i = 0; i < 3; i += 1) {
      await page.requestGC();
      await page.waitForTimeout(300);
    }
    expect(await page.evaluate((sources) => sources.filter((src) => {
      const image = new Image();
      image.src = src;
      return !image.complete;
    }), later)).toEqual([]);
  }
});
