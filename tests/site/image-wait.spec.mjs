// shared/image-wait.js：五款遊戲都要等開局用的圖全部載完才開局，慢也不能先開始計時。
// 賽道攔截的在 tests/dccs/asset-loading.spec.mjs，勇闖迷宮的物品圖在 tests/tgame/images.spec.mjs。
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, loginAs } from '../support/helpers.mjs';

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

for (const game of [
  { name: 'EFT_single', session: STUDENT, path: 'EFT/single.html', field: '[data-ui="bubble-field"] .bubble', round: '[data-ui="round"]' },
  { name: 'EFT_double', session: DOUBLE, path: 'EFT/double.html', field: '.player-1 [data-ui="bubble-field"] .bubble', round: '.player-1 [data-ui="round"]' },
]) {
  test(`${game.name}：泡泡圖還沒載完不開局，載完才出第一題`, async ({ page }) => {
    const bubble = await holdRequests(page, '**/assets/arrow/%E7%A9%BA%E6%B3%A1%E6%B3%A1.webp*');
    // 學生素材清單由測試伺服器的 /api/assets/me 立刻回空清單（server.mjs），不必等逾時。
    await loginAs(page, game.session);
    await page.goto(game.path, { waitUntil: 'domcontentloaded' });

    await expect(overlay(page)).toContainText('正在載入圖片');
    await expect.poll(bubble.count).toBeGreaterThan(0);
    // 超過舊版的 5 秒逾時仍不開局。
    await page.waitForTimeout(6000);
    await expect(page.locator(game.field)).toHaveCount(0);
    const roundBefore = await page.locator(game.round).textContent();

    bubble.release();
    await expect(overlay(page)).toHaveCount(0);
    await expect(page.locator(game.field)).toHaveCount(3);
    // 計時是載完才開始：剩餘秒數從 60 起算。
    await expect(page.locator(game.round)).toContainText('60 秒');
    expect(roundBefore).toBeTruthy();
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
    await expect.poll(held.count).toBeGreaterThan(0);
    await page.clock.fastForward(12_000);
    await expect(overlay(page)).toBeVisible();
    await expect(page.locator(game.started)).toHaveCount(0);

    await page.locator('#leave-btn').click();
    await expect(page.locator('.webgame-leave-confirm')).toBeVisible();
    await page.keyboard.press('Escape');

    held.release();
    await expect(overlay(page)).toHaveCount(0);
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
