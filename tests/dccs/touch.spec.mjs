// 觸控與滑鼠操作：點自己畫布的左半邊轉形狀閥、右半邊轉物件閥（和 ←、→ 同一邊），按下的當下就算。

import { QUERY, expect, expectNoScreen, setup, test, trackStates, watchTracks } from './helpers.mjs';

test.use({ hasTouch: true });

/** 開到第 1 關賽道上，並等一題剛出現：這題還有幾秒才換題，下面數轉了幾格時輪盤不會重建。 */
async function startTrial(page, mode) {
  await page.goto(`/DCCS/${mode}.html${QUERY}`);
  await page.locator('.dccs-level-continue').click({ timeout: 30_000 });
  await expectNoScreen(page);
  await watchTracks(page, mode);
  await page.waitForFunction(() => [...window.watchedTracks].every((track) =>
    track._target && track._target.ageMs < 1500 && track._valveShape && track._valveObject), null, { timeout: 15_000 });
}

/** 每位玩家這題兩道閥各轉了幾格：[形狀閥, 物件閥]。 */
const turns = async (page) => (await trackStates(page)).map((state) => [state.shapeTurns, state.objectTurns]);

/** 第 index 位玩家畫布上的一點：across 是從左邊算起佔寬度的比例。 */
async function pointOn(page, index, across) {
  const box = await page.locator('.dccs-canvas').nth(index).boundingBox();
  return [box.x + box.width * across, box.y + box.height / 2];
}

test('單人：點畫布左半邊轉形狀閥、右半邊轉物件閥；滑鼠按下還沒放開就算', async ({ page }) => {
  const { pageErrors } = await setup(page, 'single');
  await startTrial(page, 'single');

  await page.touchscreen.tap(...await pointOn(page, 0, 0.25));
  await expect.poll(() => turns(page)).toEqual([[1, 0]]);
  await page.touchscreen.tap(...await pointOn(page, 0, 0.75));
  await expect.poll(() => turns(page)).toEqual([[1, 1]]);

  await page.mouse.move(...await pointOn(page, 0, 0.25));
  await page.mouse.down();
  await expect.poll(() => turns(page)).toEqual([[2, 1]]);
  await page.mouse.up();
  // 放開不會再轉一格。
  await page.waitForTimeout(200);
  expect(await turns(page)).toEqual([[2, 1]]);
  expect(pageErrors).toEqual([]);
});

test('雙人：各點各的畫布，不會轉到對方的閥', async ({ page }) => {
  const { pageErrors } = await setup(page, 'double');
  await startTrial(page, 'double');

  await page.touchscreen.tap(...await pointOn(page, 1, 0.25));
  await expect.poll(() => turns(page)).toEqual([[0, 0], [1, 0]]);
  await page.touchscreen.tap(...await pointOn(page, 0, 0.75));
  await expect.poll(() => turns(page)).toEqual([[0, 1], [1, 0]]);

  // 兩根手指同時點：第二根不是主要指標，瀏覽器不會替它產生 click，所以要聽 pointerdown。
  const touchPoints = await Promise.all([0, 1].map(async (index) => {
    const [x, y] = await pointOn(page, index, 0.25);
    return { x, y, id: index };
  }));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => turns(page)).toEqual([[1, 1], [2, 0]]);
  expect(pageErrors).toEqual([]);
});
