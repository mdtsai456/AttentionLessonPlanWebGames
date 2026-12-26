// 勇闖迷宮的題目（TGame/questions.js）：讀題庫（讀不到就重試、再不行丟出錯誤）、六關主題的抽法、出題。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { STAGE_COUNT, loadThemes, makeQuestion, parseThemes, pickStageRules, stageItems } from '../../TGame/questions.js';

const theme = (id) => ({ prompt: id, correct: [`${id}-ok`], wrong: [`${id}-no`] });
const prompts = (rules) => rules.map((rule) => rule.prompt);

const CSV = '主題,主題描述,類型,項目1,項目2\n水果,可以吃的水果,正確,蘋果,香蕉\n水果,可以吃的水果,錯誤,鉛筆,鞋子\n';
const ok = (text) => ({ ok: true, text: async () => text });

/** 把 fetch 換成 replies（每次請求用下一個；函式就呼叫它），重試的等待直接跳過。回傳 { calls, delays }。 */
function stubFetch(t, replies) {
  const seen = { calls: 0, delays: [] };
  t.mock.method(globalThis, 'fetch', async () => {
    const reply = replies[Math.min(seen.calls, replies.length - 1)];
    seen.calls += 1;
    return typeof reply === 'function' ? reply() : reply;
  });
  globalThis.window = { WebGameTimers: { setTimeout: (fn, ms) => { seen.delays.push(ms); fn(); } } };
  t.after(() => { delete globalThis.window; });
  return seen;
}

test('讀題庫：讀到就回主題（提示、正確與錯誤項目）', async (t) => {
  const seen = stubFetch(t, [ok(CSV)]);
  assert.deepEqual(await loadThemes(), [
    { prompt: '請選擇符合「可以吃的水果」的方向', correct: ['蘋果', '香蕉'], wrong: ['鉛筆', '鞋子'] },
  ]);
  assert.equal(seen.calls, 1);
});

test('讀題庫：連不上或回應不是 2xx 時隔 1 秒再試，第三次讀到就用', async (t) => {
  const seen = stubFetch(t, [() => { throw new TypeError('Failed to fetch'); }, { ok: false, status: 503 }, ok(CSV)]);
  assert.equal((await loadThemes()).length, 1);
  assert.equal(seen.calls, 3);
  assert.deepEqual(seen.delays, [1000, 1000]);
});

test('讀題庫：試了三次都讀不到就丟出錯誤（不再有預設題目）', async (t) => {
  const seen = stubFetch(t, [{ ok: false, status: 404 }]);
  await assert.rejects(loadThemes(), /HTTP 404/);
  assert.equal(seen.calls, 3);
});

test('讀題庫：格式不對就丟出錯誤，不重試', async (t) => {
  const seen = stubFetch(t, [ok('這不是題庫\n1,2,3')]);
  await assert.rejects(loadThemes(), /標題列/);
  assert.equal(seen.calls, 1);
});

test('真正的題庫格式正確，主題夠抽六關，項目不重複', async () => {
  const themes = parseThemes(await readFile(new URL('../../TGame/asset/主題資料.csv', import.meta.url), 'utf8'));
  assert.ok(themes.length >= STAGE_COUNT);
  assert.equal(new Set(themes.map(({ prompt }) => prompt)).size, themes.length);
  for (const { prompt, correct, wrong } of themes) {
    assert.equal(new Set([...correct, ...wrong]).size, correct.length + wrong.length, prompt);
  }
});

test('題庫格式不對時指出是哪一列、哪個主題', () => {
  const header = '主題,主題描述,類型,項目1\n';
  assert.throws(() => parseThemes(`${header}水果,水果,對,蘋果`), /第 2 列/);
  assert.throws(() => parseThemes(`${header}水果,水果,正確,蘋果\n水果,水果,錯誤,`), /第 3 列/);
  assert.throws(() => parseThemes(`${header}水果,水果,正確,蘋果`), /「水果」少了/);
  assert.throws(() => parseThemes(`${header}水果,水果,正確,蘋果\n水果,水果,錯誤,蘋果`), /「水果」有項目同時/);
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

test('這一關可能出現的物品：正確與錯誤項目，不重複', () => {
  assert.deepEqual(stageItems({ correct: ['a', 'b'], wrong: ['c', 'a'] }), ['a', 'b', 'c']);
});
