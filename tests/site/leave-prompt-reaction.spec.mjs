// 離開詢問（瀏覽器的、遊戲內的確認框）蓋不住題目、時鐘又停著，學生可以不計時地想答案：跳過詢問的那一題不算進 avgReactionMs，
// 對錯與題數照算，下一題起照常（shared/leave-confirm.js 的 webgame:leave-prompt）。
// 賽道攔截在 tests/dccs/leave-prompt.spec.mjs。
/* global passStage, resultUpTo, state -- IM/app.js 的頂層變數與函式，在 page.evaluate 裡讀 */
import { test, expect } from '@playwright/test';
import { DOUBLE, LEAVE_PROMPTS, STUDENT, loginAs, recordWrites, startedPlayers } from '../support/helpers.mjs';

async function open(page, session, url) {
  await recordWrites(page);
  await loginAs(page, session);
  await page.goto(url);
}

for (const { prompt, askAndStay } of LEAVE_PROMPTS) {
  test(`${prompt}｜漂浮泡泡：記憶或作答時跳過詢問的那一題不算反應時間，對錯照算`, async ({ page }) => {
    await open(page, STUDENT, 'EFT/single.html');
    const players = await startedPlayers(page, 'EFT');
    const counts = () => players.evaluate(([player]) => {
      const { index, reactionSamples } = player.getState();
      return [index, reactionSamples.length];
    });
    const phase = (name) => expect.poll(() => players.evaluate(([player]) => player.getState().phase), { intervals: [50] }).toBe(name);
    const answer = async () => {
      await phase('answer');
      await page.keyboard.press('ArrowLeft');
    };

    await answer();
    expect(await counts()).toEqual([1, 1]);

    await phase('answer');
    await askAndStay(page);
    await answer();
    expect(await counts()).toEqual([2, 1]);

    await phase('memory');
    await askAndStay(page);
    await answer();
    expect(await counts()).toEqual([3, 1]);

    await answer();
    expect(await counts()).toEqual([4, 2]);
  });

  test(`${prompt}｜動物追擊令：跳過詢問的那一題不算反應時間；沒有任何一題可算時是 null`, async ({ page }) => {
    await open(page, STUDENT, 'DAT/single.html');
    const players = await startedPlayers(page, 'DAT');
    const state = () => players.evaluate(([player]) => player.getState());
    const average = () => players.evaluate(([player]) =>
      player.checkpoint(1).stats.find(({ apiname }) => apiname === 'DAT_avgReactionMs').value);

    // 準心往右移到動物身上才開始出題。
    await page.keyboard.down('ArrowRight');
    await expect.poll(async () => (await state()).phase, { intervals: [50] }).toBe('answer');
    await page.keyboard.up('ArrowRight');

    await askAndStay(page);
    await page.keyboard.press('Space');
    await expect(page.locator('[data-ui="answer-true"]')).toBeDisabled();
    expect(await average()).toBeNull();

    // 每題 10 秒，等下一題。
    await expect(page.locator('[data-ui="answer-true"]')).toBeEnabled({ timeout: 15_000 });
    // 作答時間逐格累加，出題的同一格就按會是 0。
    await page.waitForTimeout(200);
    await page.keyboard.press('Space');
    await expect(page.locator('[data-ui="answer-true"]')).toBeDisabled();
    const next = await average();
    expect(next).toBeGreaterThan(0);

    // 已經作答才跳出的詢問，不影響剛記下的那一題。
    await askAndStay(page);
    expect(await average()).toBe(next);
  });

  for (const { mode, session, keys } of [
    { mode: 'single', session: STUDENT, keys: [{ left: 'ArrowLeft', right: 'ArrowRight' }] },
    { mode: 'double', session: DOUBLE, keys: [{ left: 'KeyA', right: 'KeyD' }, { left: 'ArrowLeft', right: 'ArrowRight' }] },
  ]) {
    test(`${prompt}｜勇闖迷宮 ${mode}：跳過詢問的那一題（含答錯後的重試）不算反應時間，下一題照算`, async ({ page }) => {
      await open(page, session, `TGame/${mode}.html`);
      const players = await startedPlayers(page, 'TGame', keys.length);
      const counts = () => players.evaluate((all) => all.map((player) => {
        const { answers, reactionSamples } = player.getState();
        return [answers.length, reactionSamples.length];
      }));
      const everyone = (...pair) => keys.map(() => pair);
      /** 每位玩家作答一次；角色還在走時按鍵不算，所以按到有記錄為止。 */
      const answer = async (correct) => {
        for (const [index, side] of keys.entries()) {
          const before = (await counts())[index][0];
          await expect.poll(async () => {
            const direction = await players.evaluate((all, at) => all[at].getState().question.correct, index);
            const other = direction === 'left' ? 'right' : 'left';
            if ((await counts())[index][0] === before) await page.keyboard.press(side[correct ? direction : other]);
            return (await counts())[index][0];
          }, { intervals: [100] }).toBe(before + 1);
        }
      };

      await askAndStay(page);
      await answer(false);
      expect(await counts()).toEqual(everyone(1, 0));
      await answer(true);
      expect(await counts()).toEqual(everyone(2, 0));
      await answer(true);
      expect(await counts()).toEqual(everyone(3, 1));
    });
  }

  test(`${prompt}｜指令出擊：跳過詢問的那一關不算反應時間；題目卡上、還沒按「開始」時跳過的照算`, async ({ page }) => {
    await open(page, STUDENT, 'IM/single.html');
    const begin = async (stage) => {
      await expect(page.locator('#problem-title')).toHaveText(`第 ${stage} 關`);
      await page.locator('#start-stage-btn').press('Enter');
      await page.waitForFunction(() => state.stageLive && !state.busy);
    };
    const stats = (stage) => page.evaluate((upTo) =>
      Object.fromEntries(resultUpTo(upTo).stats.map(({ apiname, value }) => [apiname, value])), stage);

    await begin(1);
    await askAndStay(page);
    await page.evaluate(() => passStage());
    expect(await stats(1)).toMatchObject({ IM_correct: 1, IM_avgReactionMs: null });
    await page.locator('#stage-continue').click();

    await expect(page.locator('#problem-title')).toHaveText('第 2 關');
    await askAndStay(page);
    await begin(2);
    await page.waitForTimeout(300);
    await page.evaluate(() => passStage());
    const second = await page.evaluate(() => state.stageResults[1].timeUsage * 1000);
    expect(second).toBeGreaterThan(0);
    const both = await stats(2);
    expect(both.IM_correct).toBe(2);
    expect(both.IM_avgReactionMs).toBeCloseTo(second, 3);
  });
}
