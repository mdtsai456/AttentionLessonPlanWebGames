// 動物追擊令：顏色題的字在題目卡上要看得清楚（#276）。
// 字是 42px 左右的粗體，門檻用大字的 3:1。黃色（#f5e500）在米色底上只有 1.26:1，色碼又不能改深
// （改深就不像黃色），所以只有黃字外圍描一圈深色；其他五色原樣不動。
import assert from 'node:assert/strict';
import { test, selector } from './helpers.mjs';
import { expectNoErrors } from './animal-model.mjs';

const MIN_CONTRAST = 3;

const channels = (css) => css.match(/rgba?\(([^)]+)\)/)[1].split(',').slice(0, 3).map(Number);
function luminance(css) {
  const [r, g, b] = channels(css).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// 之後的題目依序是六色各一題（色名與字色相同），照真的 colorQuestion() 出，只是把亂數換成指定的值。
// 雙人每一題兩位玩家各抽一次，同一題要抽到同一色。
function askEachColorInTurn(playerCount) {
  let next = 0;
  const { colorQuestion, COLORS } = window.DatQuestions;
  window.DatQuestions.randomQuestion = () => {
    const values = [0.1, (Math.floor(next / playerCount) % COLORS.length + 0.5) / COLORS.length];
    next += 1;
    const random = Math.random;
    Math.random = () => values.shift();
    try { return colorQuestion(); } finally { Math.random = random; }
  };
}

for (const game of ['single', 'double']) {
  test(`${game === 'single' ? '單人' : '雙人'}：六色的字在題目卡上都至少 3:1，只有黃字多一圈深色描邊`, async ({ openGame }) => {
    const session = await openGame({ game, mode: 'game' });
    const { driver, page } = session;
    // 先等每位玩家的第 1 題都出了才換掉出題方式：openGame 回來時第 1 題不一定已經出了，
    // 太早換的話第 1 題就是紅色，後面每一題都差一格。換了之後從第 2 題開始才是指定的顏色。
    await driver.waitFor(
      (players) => players.every((p) => window.__qa.questions[p].length > 0),
      '第 1 題出現',
      { arg: driver.players },
    );
    await page.evaluate(askEachColorInTurn, driver.players.length);
    const colors = await page.evaluate(() => window.DatQuestions.COLORS);
    await driver.playQuestion(...driver.players.map(() => 'correct'));

    for (const [index, { name, code }] of colors.entries()) {
      await driver.waitFor(
        ({ n, players }) => players.every((p) => window.__qa.questions[p].length > n),
        `${name}的題目出現`,
        { arg: { n: index + 1, players: driver.players } },
      );
      for (const p of driver.players) {
        const shown = await page.evaluate(({ textSelector, hex }) => {
          const el = document.querySelector(textSelector);
          const style = getComputedStyle(el);
          const probe = document.createElement('span');
          probe.style.color = hex;
          document.body.append(probe);
          const expected = getComputedStyle(probe).color;
          probe.remove();
          return {
            text: el.textContent,
            color: style.color,
            expected,
            shadow: style.textShadow,
            stroke: style.webkitTextStrokeWidth,
            card: getComputedStyle(el.closest('.question-panel')).backgroundColor,
          };
        }, { textSelector: selector(game, 'question-text', p), hex: code });
        const who = `${name}（玩家 ${p + 1}）`;
        assert.equal(shown.text, name, who);
        assert.equal(shown.color, shown.expected, `${who}：字色就是題庫的色碼，不改深`);
        const outlined = shown.shadow !== 'none';
        assert.equal(outlined, name === '黃色', `${who}：只有黃字描邊，text-shadow 是 ${shown.shadow}`);
        assert.equal(shown.stroke, '0px', `${who}：描邊畫在字的後面，不用會吃掉字的 text-stroke`);
        // 描了邊的字看的是那圈邊和底色的對比。
        const seen = outlined ? shown.shadow : shown.color;
        const ratio = contrast(seen, shown.card);
        assert.ok(ratio >= MIN_CONTRAST, `${who}：對比 ${ratio.toFixed(2)}:1，不到 ${MIN_CONTRAST}:1`);
      }
      await driver.playQuestion(...driver.players.map(() => 'correct'));
    }
    expectNoErrors(session);
  });
}
