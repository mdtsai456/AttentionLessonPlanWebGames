// 觸控、滑鼠與組合鍵：點哪一排選項就轉哪一道閥（上排形狀閥、下排物件閥），按下的當下就算。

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

/**
 * 第 index 位玩家畫布上，某一排選項裡一格的位置，用引擎畫選項的同一個投影算。
 * @param {'SHAPE' | 'OBJECT'} row 上排（形狀閥）或下排（物件閥）
 * @param {-1 | 0 | 1} slot 中間那一格的左邊、中間、右邊
 * @param {number} [down] 從這一格的中心往下移幾個「格高」：0.45 是快到下緣，-0.45 是快到上緣
 */
async function slotOn(page, index, row, slot, down = 0) {
  const box = await page.locator('.dccs-canvas').nth(index).boundingBox();
  return page.evaluate(async ({ box, row, slot, down }) => {
    const [{ CONFIG }, { project }] = await Promise.all([
      import('/DCCS/js/config.js'),
      import('/DCCS/js/render/projection.js'),
    ]);
    const viewport = { x: box.x, y: box.y, w: box.width, h: box.height };
    const { x, y, size } = project(CONFIG[`Z_VALVE_${row}`], slot * CONFIG.SLOT_LANE_SPACING, viewport);
    return [x, y + size * down];
  }, { box, row, slot, down });
}

test('單人：點上排轉形狀閥、點下排轉物件閥，點那一排的左邊右邊都一樣；滑鼠按下還沒放開就算', async ({ page }) => {
  const { pageErrors } = await setup(page, 'single');
  await startTrial(page, 'single');

  await page.touchscreen.tap(...await slotOn(page, 0, 'SHAPE', 1));
  await expect.poll(() => turns(page)).toEqual([[1, 0]]);
  await page.touchscreen.tap(...await slotOn(page, 0, 'OBJECT', -1));
  await expect.poll(() => turns(page)).toEqual([[1, 1]]);

  await page.mouse.move(...await slotOn(page, 0, 'SHAPE', -1));
  await page.mouse.down();
  await expect.poll(() => turns(page)).toEqual([[2, 1]]);
  await page.mouse.up();
  // 放開不會再轉一格。
  await page.waitForTimeout(200);
  expect(await turns(page)).toEqual([[2, 1]]);
  expect(pageErrors).toEqual([]);
});

test('單人：點在選項的邊緣也算那一排', async ({ page }) => {
  const { pageErrors } = await setup(page, 'single');
  await startTrial(page, 'single');

  // 兩排最靠近的地方：上排選項的下緣、下排選項的上緣。
  await page.touchscreen.tap(...await slotOn(page, 0, 'SHAPE', 0, 0.45));
  await expect.poll(() => turns(page)).toEqual([[1, 0]]);
  await page.touchscreen.tap(...await slotOn(page, 0, 'OBJECT', 0, -0.45));
  await expect.poll(() => turns(page)).toEqual([[1, 1]]);
  expect(pageErrors).toEqual([]);
});

test('單人：點在兩排選項以外的地方不算', async ({ page }) => {
  const { pageErrors } = await setup(page, 'single');
  await startTrial(page, 'single');

  const box = await page.locator('.dccs-canvas').boundingBox();
  // 從上到下：計分列、目標物飛來的賽道、上排的正上方、畫布最下緣。
  for (const down of [0.05, 0.45, 0.58, 0.99]) {
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * down);
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.45);
  await page.waitForTimeout(200);
  expect(await turns(page)).toEqual([[0, 0]]);

  // 畫布還收得到點擊：接著點上排，照樣轉一格。
  await page.touchscreen.tap(...await slotOn(page, 0, 'SHAPE', 0));
  await expect.poll(() => turns(page)).toEqual([[1, 0]]);
  expect(pageErrors).toEqual([]);
});

test('雙人：各點各的畫布，不會轉到對方的閥', async ({ page }) => {
  const { pageErrors } = await setup(page, 'double');
  await startTrial(page, 'double');

  await page.touchscreen.tap(...await slotOn(page, 1, 'SHAPE', 1));
  await expect.poll(() => turns(page)).toEqual([[0, 0], [1, 0]]);
  await page.touchscreen.tap(...await slotOn(page, 0, 'OBJECT', -1));
  await expect.poll(() => turns(page)).toEqual([[0, 1], [1, 0]]);

  // 兩根手指同時點：第二根不是主要指標，瀏覽器不會替它產生 click，所以要聽 pointerdown。
  const touchPoints = await Promise.all([0, 1].map(async (index) => {
    const [x, y] = await slotOn(page, index, 'SHAPE', 1);
    return { x, y, id: index };
  }));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => turns(page)).toEqual([[1, 1], [2, 0]]);
  expect(pageErrors).toEqual([]);
});

test('同時按著 Ctrl、Alt、Command 的方向鍵是瀏覽器的快捷鍵，不轉閥也不攔住', async ({ page }) => {
  const { pageErrors } = await setup(page, 'single');
  await startTrial(page, 'single');
  // dispatchEvent 回 true：沒有 preventDefault。
  expect(await page.evaluate(() => ['ctrlKey', 'altKey', 'metaKey'].map((modifier) =>
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowLeft', [modifier]: true, cancelable: true }))))).toEqual([true, true, true]);
  await page.waitForTimeout(200);
  expect(await turns(page)).toEqual([[0, 0]]);
  expect(pageErrors).toEqual([]);
});
