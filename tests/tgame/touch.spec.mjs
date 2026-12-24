// 勇闖迷宮：觸控與滑鼠作答。點自己畫面的左半邊選左、右半邊選右，按下的當下就算（和鍵盤同一個時機）。
import assert from 'node:assert/strict';
import { test } from './helpers.mjs';

const ROOTS = { single: ['.stage'], double: ['[data-player="p1"]', '[data-player="p2"]'] };

/** 第 index 位玩家畫面上 side 那一半的一點。 */
async function pointOn(t, game, index, side) {
  const box = await t.page.locator(ROOTS[game][index]).boundingBox();
  return { x: box.x + box.width * (side === 'left' ? 0.25 : 0.75), y: box.y + box.height / 2 };
}
const other = (side) => (side === 'left' ? 'right' : 'left');
const answers = async (t) => (await t.snapshot()).players.map((player) => player.answers.map(({ correct }) => correct));

for (const game of ['single', 'double']) {
  test(`touch ${game} 滑鼠按下正確那一邊就算答對，放開不會再算一次`, async ({ gamePage }) => {
    const t = await gamePage(game);
    try {
      await t.ready();
      const { players } = await t.snapshot();
      for (const [index, player] of players.entries()) {
        const { x, y } = await pointOn(t, game, index, player.question.correct);
        await t.page.mouse.move(x, y);
        await t.page.mouse.down();
        assert.deepEqual((await answers(t))[index], [true], '按下的當下就作答');
        await t.page.mouse.up();
      }
      assert.deepEqual(await answers(t), players.map(() => [true]));
      assert.ok((await t.snapshot()).players.every((player) => player.score === 1));
    } finally { await t.close(); }
  });
}

test('touch single 點錯的那一邊算答錯；點「離開」是按鈕，不算作答', async ({ gamePage }) => {
  const t = await gamePage('single');
  try {
    await t.ready();
    await t.page.click('#leave-btn');
    assert.deepEqual(await answers(t), [[]], '「離開」在畫面右半邊，但它是按鈕');
    await t.page.locator('.webgame-leave-confirm__stay').click();
    const [{ question }] = (await t.snapshot()).players;
    const { x, y } = await pointOn(t, 'single', 0, other(question.correct));
    await t.page.mouse.click(x, y);
    assert.deepEqual(await answers(t), [[false]]);
  } finally { await t.close(); }
});

// 兩位玩家同時按：第二根手指不是主要指標，瀏覽器不會替它產生 click，所以作答要聽 pointerdown。
test('touch double 兩根手指同時點，兩位玩家都算作答', async ({ gamePage }) => {
  const t = await gamePage('double');
  try {
    await t.ready();
    const { players } = await t.snapshot();
    const touchPoints = await Promise.all(players.map(async (player, index) =>
      ({ ...await pointOn(t, 'double', index, player.question.correct), id: index })));
    const cdp = await t.context.newCDPSession(t.page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
    assert.deepEqual(await answers(t), [[true], [true]]);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.deepEqual(await answers(t), [[true], [true]]);
  } finally { await t.close(); }
});
