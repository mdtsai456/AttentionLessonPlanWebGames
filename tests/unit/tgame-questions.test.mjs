// 勇闖迷宮的題目（TGame/questions.js）：六關主題的抽法、出題，與預設題目不能把也算對的物品當錯誤選項。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STAGE_RULES, STAGE_COUNT, makeQuestion, pickStageRules, stageItems } from '../../TGame/questions.js';

const theme = (id) => ({ prompt: id, correct: [`${id}-ok`], wrong: [`${id}-no`] });
const prompts = (rules) => rules.map((rule) => rule.prompt);

test('讀不到 CSV（null）時用預設的六關', () => {
  assert.equal(pickStageRules(null), DEFAULT_STAGE_RULES);
  assert.equal(DEFAULT_STAGE_RULES.length, STAGE_COUNT);
});

test('主題剛好 6 個照檔案順序，不足時循環補足，超過時抽 6 個不重複', () => {
  const themes = Array.from({ length: 10 }, (_, index) => theme(`T${index}`));
  assert.deepEqual(prompts(pickStageRules(themes.slice(0, 6))), ['T0', 'T1', 'T2', 'T3', 'T4', 'T5']);
  assert.deepEqual(prompts(pickStageRules(themes.slice(0, 4))), ['T0', 'T1', 'T2', 'T3', 'T0', 'T1']);
  const picked = prompts(pickStageRules(themes));
  assert.equal(picked.length, STAGE_COUNT);
  assert.equal(new Set(picked).size, STAGE_COUNT);
});

test('出題：正確物品在 correct 那一邊，另一邊是錯誤物品，兩邊都會出現', () => {
  const rule = theme('T');
  const sides = new Set();
  for (let i = 0; i < 200; i += 1) {
    const { prompt, items, correct } = makeQuestion(rule);
    assert.equal(prompt, 'T');
    assert.deepEqual(items, correct === 'left' ? ['T-ok', 'T-no'] : ['T-no', 'T-ok']);
    sides.add(correct);
  }
  assert.deepEqual([...sides].sort(), ['left', 'right']);
});

// 魚也能吃、雨靴也是下雨時用的：當成錯誤選項會讓學生選對卻算錯。
for (const [level, prompt, item] of [[1, /可以吃的食物/, 'fish'], [4, /下雨時用的/, 'boot']]) {
  test(`預設第 ${level} 關不會出現 ${item}`, () => {
    const rule = DEFAULT_STAGE_RULES[level - 1];
    assert.match(rule.prompt, prompt);
    assert.ok(!stageItems(rule).includes(item));
    for (let i = 0; i < 500; i += 1) assert.ok(!makeQuestion(rule).items.includes(item));
  });
}
