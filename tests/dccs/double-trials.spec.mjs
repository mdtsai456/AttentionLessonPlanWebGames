// 雙人兩位各自出題：並排坐時，照旁邊的人作答沒有用。

import { QUERY, expect, expectNoScreen, setup, test, watchTracks } from './helpers.mjs';

test('雙人兩位的題目不同', async ({ page }) => {
  const { pageErrors } = await setup(page, 'double');
  // 固定種子：每次都是同一組題目，不會剛好抽到一樣的。
  await page.goto(`/DCCS/double.html${QUERY}${QUERY ? '&' : '?'}seed=42`);
  await page.locator('.dccs-level-continue').click({ timeout: 30_000 });
  await expectNoScreen(page);
  await watchTracks(page, 'double');
  await page.waitForFunction(() => [...window.watchedTracks].every((track) => track._target && track._valveObject), null, { timeout: 15_000 });
  const [first, second] = await page.evaluate(() => [...window.watchedTracks].map((track) => JSON.stringify([
    track._target.frame.id, track._target.content.id,
    track._valveShape.items.map((item) => item.id), track._valveObject.items.map((item) => item.id),
  ])));
  expect(first).not.toBe(second);
  expect(pageErrors).toEqual([]);
});
