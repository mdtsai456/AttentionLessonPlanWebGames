// shared/tap-guard.js：對話框的按鈕連點兩下，第二下不能落到底下的遊戲變成一次作答。
import assert from 'node:assert/strict';
import { test } from './helpers.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 在按鈕中央連點兩下（間隔 gap 毫秒），回傳這個位置。 */
async function doubleTap(page, selector, gap) {
  const button = page.locator(selector);
  await button.waitFor({ state: 'visible' });
  const box = await button.boundingBox();
  const point = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.click(...point);
  await sleep(gap);
  await page.mouse.click(...point);
  return point;
}

const answerCount = async (t) => (await t.snapshot()).players[0].answers.length;

for (const gap of [80, 250]) {
  test(`過關畫面連點兩下「繼續」（間隔 ${gap} 毫秒）：第二下不算作答，之後的點擊照常`, async ({ gamePage }) => {
    const t = await gamePage('single');
    await t.ready();
    await t.answer();
    await t.advance(60100);
    const before = await answerCount(t);
    const point = await doubleTap(t.page, '#stage-continue', gap);
    assert.equal((await t.snapshot()).level, 2, '第一下進到第 2 關');
    assert.equal(await answerCount(t), before, '第二下不算作答');
    // 換題後 320 毫秒內本來就不收作答（tgame.js），等過了再點同一個位置。
    await sleep(400);
    await t.advance(400);
    await t.page.mouse.click(...point);
    assert.equal(await answerCount(t), before + 1, '防護過了以後，點擊照常作答');
    await t.close();
  });
}

test('離開確認框連點兩下「繼續遊戲」：第二下不算作答', async ({ gamePage }) => {
  const t = await gamePage('single');
  await t.ready();
  const before = await answerCount(t);
  await t.page.click('#leave-btn');
  await doubleTap(t.page, '.webgame-leave-confirm__stay', 150);
  assert.equal(await answerCount(t), before);
  await t.close();
});
