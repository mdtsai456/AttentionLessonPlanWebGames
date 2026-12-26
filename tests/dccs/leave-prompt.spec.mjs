// 離開詢問（瀏覽器的、遊戲內的確認框）蓋不住賽道、時鐘又停著：詢問時還沒轉過的閥不算反應時間，已經轉過的照算，下一題起照常。

import { LEAVE_PROMPTS } from '../support/helpers.mjs';
import { QUERY, expect, expectNoScreen, setup, test, watchTracks } from './helpers.mjs';

for (const { prompt, askAndStay } of LEAVE_PROMPTS) {
  for (const { mode, keys } of [
    { mode: 'single', keys: { shape: ['KeyA'], object: ['KeyD'] } },
    { mode: 'double', keys: { shape: ['KeyA', 'ArrowLeft'], object: ['KeyD', 'ArrowRight'] } },
  ]) {
    test(`${prompt}｜${mode}：詢問前轉過的閥照算，詢問後才轉的不算；下一題兩道都算`, async ({ page }) => {
      const { pageErrors } = await setup(page, mode);
      await page.goto(`/DCCS/${mode}.html${QUERY}`);
      await page.locator('.dccs-level-continue').click({ timeout: 30_000 });
      await expectNoScreen(page);
      await watchTracks(page, mode);

      const press = async (codes) => { for (const code of codes) await page.keyboard.press(code); };
      const settled = (name) => page.waitForFunction((valve) => [...window.watchedTracks].every((track) =>
        track[valve]._settledSteps + track[valve].pendingSteps === 1), name);
      /** 每位玩家第 trial 題兩道閥的 firstInputMs 有沒有值：[形狀閥, 物件閥]。 */
      const timed = (trial) => page.evaluate((index) => [...window.watchedTracks].map((track) =>
        ['shape', 'object'].map((kind) => {
          const row = track.stats.rows().find((item) => item.trialIndex === index && item.valveKind === kind);
          return row ? row.firstInputMs !== null : 'pending';
        })), trial);
      const each = (pair) => keys.shape.map(() => pair);
      /** 等第 trial 題剛出現。 */
      const trialStarts = (trial) => page.waitForFunction((index) => [...window.watchedTracks].every((track) =>
        track._currentTrialIndex === index && track._target.ageMs < 1500), trial, { timeout: 20_000 });

      await trialStarts(0);
      await press(keys.shape);
      await settled('_valveShape');
      await askAndStay(page);
      await press(keys.object);
      await settled('_valveObject');
      await expect.poll(() => timed(0), { timeout: 20_000 }).toEqual(each([true, false]));

      await trialStarts(1);
      await press([...keys.shape, ...keys.object]);
      await expect.poll(() => timed(1), { timeout: 20_000 }).toEqual(each([true, true]));
      expect(pageErrors).toEqual([]);
    });
  }
}
