// 動物追擊令：雙人和單人出一樣的題目（#188）。
// 亂數固定成同一個值時，不管程式先抽哪個亂數，兩個頁面出的題目都要一字不差，字色也相同。
// 規則本身（六色、算術範圍）釘在 tests/unit/dat-questions.test.mjs；這裡釘的是兩個頁面真的照同一份規則出題。
import assert from 'node:assert/strict';
import { test } from './helpers.mjs';
import { expectNoErrors } from './animal-model.mjs';

// 頁面上依序出現的前 count 題：每題是 [玩家 1, 玩家 2?] 的題型、題目與字色。
// 雙人練習的題型多一個「【練習 1/2】」前綴，只是標示，比對時拿掉。
async function shownQuestions(openGame, { game, mode, randomValue, count }) {
  const session = await openGame({ game, mode, randomValue });
  try {
    const { driver } = session;
    const shown = [];
    for (let i = 0; i < count; i++) {
      await driver.waitFor(
        ({ n, players }) => players.every((p) => window.__qa.questions[p].length > n),
        `第 ${i + 1} 題出現`,
        { arg: { n: i, players: driver.players } },
      );
      const snaps = await driver.snapshot();
      shown.push(snaps.map((s) => ({
        type: s.questionType.replace(/^【練習 \d+\/\d+】/, ''),
        text: s.questionText,
        color: s.questionColor,
      })));
      await driver.playQuestion(...driver.players.map(() => 'correct'));
    }
    expectNoErrors(session);
    return shown;
  } finally {
    await session.context.close();
  }
}

test.describe('DAT 單人、雙人出題規則相同', () => {
  // 0.3 是顏色題（藍色，舊雙人色碼不同）；0.6、0.95 是數學題（舊雙人算術範圍不同）。
  const cases = [
    { mode: 'game', randomValue: 0.3, count: 1 },
    { mode: 'game', randomValue: 0.6, count: 1 },
    { mode: 'game', randomValue: 0.95, count: 1 },
    { mode: 'practice', randomValue: 0.3, count: 2 },
    { mode: 'practice', randomValue: 0.95, count: 2 },
  ];
  for (const { mode, randomValue, count } of cases) {
    test(`${mode === 'game' ? '正式' : '練習'}模式、亂數 ${randomValue}：雙人兩位玩家的題目和單人一樣`, async ({ openGame }) => {
      const single = await shownQuestions(openGame, { game: 'single', mode, randomValue, count });
      const double = await shownQuestions(openGame, { game: 'double', mode, randomValue, count });
      for (let i = 0; i < count; i++) {
        const [expected] = single[i];
        assert.match(expected.type, /判斷/, `單人第 ${i + 1} 題應已出題`);
        assert.deepEqual(double[i], [expected, expected], `第 ${i + 1} 題`);
      }
    });
  }
});
