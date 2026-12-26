// 桌面 Chrome 的實際位置測試。使用真實準心與動物位置，透過鍵盤與滑鼠操作。
import assert from 'node:assert/strict';
import { test, RESULT_RE, selector } from './helpers.mjs';
import { expectNoErrors } from './animal-model.mjs';

async function positions(page) {
  return page.evaluate(() => {
    return [...document.querySelectorAll('.player')].map((root) => {
      const cross = root.querySelector('[data-ui="crosshair"]');
      const field = root.querySelector('[data-ui="field"]').getBoundingClientRect();
      const box = cross.getBoundingClientRect();
      // 準心中心在場地裡的位置（%），取到小數兩位：畫面座標的零頭不算移動。
      const at = (value) => Math.round(value * 100) / 100;
      return {
        x: at((box.left + box.width / 2 - field.left) / field.width * 100),
        y: at((box.top + box.height / 2 - field.top) / field.height * 100),
      };
    });
  });
}

async function holdMouseDirection(session, game, player, direction, duration) {
  const button = session.page.locator(game === 'single' ? `[data-move="${direction}"]` : `.player-${player + 1} [data-move="${direction}"]`);
  const box = await button.boundingBox();
  assert.ok(box, '滑鼠方向按鈕必須在桌面畫面可見');
  await session.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await session.page.mouse.down();
  await session.page.clock.runFor(duration);
  await session.page.mouse.up();
}

test.describe('動物追擊令桌面鍵盤滑鼠', () => {
  for (const game of ['single', 'double']) {
    test(`${game}：方向按鈕按住移動與放開停止、鍵盤瞄準、連按計一次、失焦清鍵`, async ({ openGame }) => {
      const session = await openGame({ game, mode: game === 'double' ? 'practice' : 'game', realAim: true });
      const players = game === 'double' ? [0, 1] : [0];
      const movementKeys = game === 'double' ? ['KeyD', 'ArrowRight'] : ['ArrowRight'];
      try {
        await session.page.evaluate(() => { Math.random = () => 0.25; });
        // 雙人模式開始正式場次時，已產生第一題。先固定亂數，再點擊畫面按鈕開始遊戲。
        if (game === 'double') {
          await session.page.locator('[data-action="start-game"]').click({ timeout: 5000 });
          // 按下後要先查這個課次的報表，查完才真的開始正式場次並把準心放回起點。
          // 不等它的話，開局可能剛好落在下面按住方向鈕的途中，準心被重設，看起來像沒有移動。
          await session.driver.waitFor(
            () => [...document.querySelectorAll('[data-ui="field"]')].every((field) => field.dataset.mode === 'game'),
            '進入正式模式',
          );
        }
        assert.deepEqual(await positions(session.page), players.map(() => ({ x: 25, y: 50 })));
        for (const p of players) {
          const before = await positions(session.page);
          await holdMouseDirection(session, game, p, 'left', 300);
          const after = await positions(session.page);
          assert.ok(after[p].x < before[p].x, `P${p + 1} 按住滑鼠方向鈕必須移動`);
          for (const other of players.filter((i) => i !== p)) assert.deepEqual(after[other], before[other], '玩家方向操作互不影響');
          await session.page.clock.runFor(300);
          assert.deepEqual(await positions(session.page), after, '滑鼠放開後準心停止');
        }
        assert.ok((await session.page.locator(selector(game, 'question-type')).textContent()).includes('等待瞄準'));
        for (const key of movementKeys) await session.page.keyboard.down(key);
        await session.driver.waitFor(
          (count) => window.__qa.questions.slice(0, count).every((list) => list.length === 1),
          '以實際準心碰到動物開始題目', { arg: players.length, stepMs: 20, maxMs: 3000 },
        );
        // 進入命中邊界後，持續移動一幀，使兩位玩家的準心皆進入動物範圍。
        await session.page.clock.runFor(100);
        for (const key of movementKeys) await session.page.keyboard.up(key);
        const aimed = await positions(session.page);
        assert.ok(aimed.every((position) => position.x > 40), '須實際移到動物附近，不能靠假命中');

        for (const key of game === 'double' ? ['Space', 'Enter'] : ['Space']) {
          await session.page.keyboard.press(key);
          await session.page.keyboard.press(key);
        }
        const scores = await Promise.all(players.map((p) => session.page.locator(selector(game, 'score', p)).textContent()));
        assert.deepEqual(scores, players.map(() => '1 分'), '同題連按兩次只計一次分');
        const results = await session.page.evaluate(({ count, re }) => window.__qa.feedback.slice(0, count).map((list) => list.filter((text) => new RegExp(re).test(text)).length), { count: players.length, re: RESULT_RE.source });
        assert.deepEqual(results, players.map(() => 1), '每玩家同題只判定一次');

        for (const key of game === 'double' ? ['KeyA', 'ArrowLeft'] : ['ArrowLeft']) await session.page.keyboard.down(key);
        await session.page.clock.runFor(200);
        await session.page.evaluate(() => window.dispatchEvent(new Event('blur')));
        const afterBlur = await positions(session.page);
        await session.page.clock.runFor(300);
        assert.deepEqual(await positions(session.page), afterBlur, '失焦後不得持續移動');
        expectNoErrors(session);
        assert.deepEqual(session.sessionPosts, [], '操控測試未完成六關，不寫入成績');
      } finally { await session.context.close(); }
    });
  }

  test('single：「正確」按鈕按下去就作答，不必等放開（和鍵盤同一個時機）；放開不會再算一次', async ({ openGame }) => {
    const session = await openGame({ game: 'single' });
    try {
      await session.driver.waitFor(() => window.__qa.questions[0].length === 1, '第一題出現');
      const judged = () => session.page.evaluate(
        (re) => window.__qa.feedback[0].filter((text) => new RegExp(re).test(text)).length, RESULT_RE.source,
      );
      const box = await session.page.locator('[data-ui="answer-true"]').boundingBox();
      await session.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await session.page.mouse.down();
      assert.equal(await judged(), 1, '按下的當下就判定');
      await session.page.mouse.up();
      assert.equal(await judged(), 1, '放開不會再判定一次');
      expectNoErrors(session);
    } finally { await session.context.close(); }
  });

  test('single：真實 requestAnimationFrame 與時鐘可用鍵盤開始及作答', async ({ openGame }) => {
    const session = await openGame({ game: 'single', realAim: true, realClock: true });
    try {
      await session.page.evaluate(() => { Math.random = () => 0.25; });
      await session.page.keyboard.down('ArrowRight');
      await session.page.waitForFunction(() => window.__qa.questions[0].length === 1, null, { timeout: 5000 });
      await session.page.keyboard.up('ArrowRight');
      await session.page.keyboard.press('Space');
      await session.page.keyboard.press('Space');
      assert.equal(await session.page.locator('[data-ui="score"]').textContent(), '1 分');
      const started = await session.page.evaluate(() => ({ question: document.querySelector('[data-ui="question-type"]').textContent, timer: document.querySelector('[data-ui="time-text"]').textContent }));
      assert.match(started.question, /判斷/);
      assert.doesNotMatch(started.timer, /尚未開始/);
      expectNoErrors(session);
      assert.deepEqual(session.sessionPosts, []);
    } finally { await session.context.close(); }
  });
});
