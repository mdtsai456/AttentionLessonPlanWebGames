// shared/dat-questions.js 單元測試：動物追擊令單人、雙人共用的出題規則（#188）。
// 規則照單人原本的寫法釘住；要改規則就得改這裡，單人、雙人一起變。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

const scriptPath = path.join(SITE_ROOT, 'shared/dat-questions.js');

const context = vm.createContext({ window: {} });
vm.runInContext(fs.readFileSync(scriptPath, 'utf8'), context, { filename: scriptPath });
const api = context.window.DatQuestions;
// 腳本在 vm 裡跑，用的是那邊的 Math；固定亂數要改那一個。
const vmMath = vm.runInContext('Math', context);
const realRandom = vmMath.random;
afterEach(() => { vmMath.random = realRandom; });
// 物件來自另一個 realm，比對前先轉成一般的值。
const plain = (value) => JSON.parse(JSON.stringify(value));

const COLOR_TYPE = '顏色判斷：色名與字色是否相同？';
const MATH_TYPE = '數學判斷：算式答案是否正確？';
const SINGLE_COLORS = [
  { name: '紅色', code: '#c52c35' },
  { name: '藍色', code: '#1e88e5' },
  { name: '綠色', code: '#168047' },
  // 黃色在題目卡的米色底上只有 1.26:1：色碼不變，顯示時外圍描一圈深色（#276）。
  { name: '黃色', code: '#f5e500', outline: true },
  { name: '黑色', code: '#212121' },
  { name: '紫色', code: '#8e24aa' },
];
const MATH_RE = /^(\d+) ([+−]) (\d+) = (\d+)$/;

test('共用腳本提供 window.DatQuestions', () => {
  assert.ok(context.window.DatQuestions, 'shared/dat-questions.js 要掛上 window.DatQuestions');
});

test('顏色就是單人原本的六色與色碼（有黑色、沒有橘色），只有黃色標成要描邊', () => {
  assert.deepEqual(plain(api.COLORS), SINGLE_COLORS);
});

test('顏色題：色名、字色都在六色裡，answer 等於字色是否就是色名的顏色，六色都會出現；字色是黃色才描邊', () => {
  const codeByName = Object.fromEntries(SINGLE_COLORS.map((c) => [c.name, c.code]));
  const names = new Set();
  let trueCount = 0;
  for (let i = 0; i < 2000; i++) {
    const q = api.colorQuestion();
    assert.equal(q.type, COLOR_TYPE);
    assert.ok(q.text in codeByName, `未知色名 ${q.text}`);
    assert.ok(SINGLE_COLORS.some((c) => c.code === q.color), `未知字色 ${q.color}`);
    assert.equal(q.answer, codeByName[q.text] === q.color);
    assert.equal(q.outline, q.color === '#f5e500', `${q.text}／${q.color}`);
    names.add(q.text);
    if (q.answer) trueCount++;
  }
  assert.equal(names.size, 6, [...names].join());
  // 二項分布 n=2000、p=0.5 時，結果落在 [800, 1200] 外的機率極低。
  assert.ok(trueCount >= 800 && trueCount <= 1200, `相同 ${trueCount} / 2000`);
});

test('數學題：加法 1–10 + 1–10、減法被減數 5–19 減 1 到被減數；錯的答案差 1–3 且不小於 1', () => {
  const seen = { maxSum: 0, minSum: Infinity, maxMinuend: 0, minMinuend: Infinity, zero: false };
  let trueCount = 0;
  for (let i = 0; i < 4000; i++) {
    const q = api.mathQuestion();
    assert.equal(q.type, MATH_TYPE);
    assert.equal(q.color, '#65462f');
    assert.ok(!q.outline, '算式不描邊');
    const m = q.text.match(MATH_RE);
    assert.ok(m, `算式格式錯誤：${q.text}`);
    const [a, b, shown] = [Number(m[1]), Number(m[3]), Number(m[4])];
    let actual;
    if (m[2] === '+') {
      assert.ok(a >= 1 && a <= 10 && b >= 1 && b <= 10, `加數超出 1–10：${q.text}`);
      actual = a + b;
      seen.maxSum = Math.max(seen.maxSum, actual);
      seen.minSum = Math.min(seen.minSum, actual);
    } else {
      assert.ok(a >= 5 && a <= 19, `被減數超出 5–19：${q.text}`);
      assert.ok(b >= 1 && b <= a, `減數超出 1–被減數：${q.text}`);
      actual = a - b;
      seen.maxMinuend = Math.max(seen.maxMinuend, a);
      seen.minMinuend = Math.min(seen.minMinuend, a);
      if (actual === 0) seen.zero = true;
    }
    assert.equal(q.answer, actual === shown, q.text);
    if (q.answer) trueCount++;
    else {
      assert.ok(shown >= 1, `錯的答案小於 1：${q.text}`);
      assert.ok([-2, -1, 1, 2, 3].includes(shown - actual), `錯的答案差太多：${q.text}`);
    }
  }
  assert.deepEqual(seen, { maxSum: 20, minSum: 2, maxMinuend: 19, minMinuend: 5, zero: true });
  assert.ok(trueCount >= 1700 && trueCount <= 2300, `正確 ${trueCount} / 4000`);
});

test('數學題的邊界：亂數最小是 1 + 1 = 2（正確），亂數最大是 19 − 19，答案 0 錯成 3', () => {
  vmMath.random = () => 0;
  assert.deepEqual(plain(api.mathQuestion()), { type: MATH_TYPE, text: '1 + 1 = 2', color: '#65462f', answer: true });
  vmMath.random = () => 0.999;
  assert.deepEqual(plain(api.mathQuestion()), { type: MATH_TYPE, text: '19 − 19 = 3', color: '#65462f', answer: false });
});

test('正式模式每題隨機：亂數偏低出顏色題、偏高出數學題，實際比例各半', () => {
  vmMath.random = () => 0.25;
  assert.equal(api.randomQuestion().type, COLOR_TYPE);
  vmMath.random = () => 0.75;
  assert.equal(api.randomQuestion().type, MATH_TYPE);
  vmMath.random = realRandom;
  let colorCount = 0;
  for (let i = 0; i < 400; i++) if (api.randomQuestion().type === COLOR_TYPE) colorCount++;
  // 二項分布 n=400、p=0.5 時，結果落在 [120, 280] 外的機率極低。
  assert.ok(colorCount >= 120 && colorCount <= 280, `顏色題 ${colorCount} / 400`);
});

test('練習：顏色、數學輪流，2 題就是各一題，不受亂數影響', () => {
  for (const random of [() => 0.25, () => 0.75, realRandom]) {
    vmMath.random = random;
    for (let run = 0; run < 20; run++) {
      assert.deepEqual(plain(api.practiceQuestions(2).map((q) => q.type)), [COLOR_TYPE, MATH_TYPE]);
    }
  }
  assert.deepEqual(plain(api.practiceQuestions(3).map((q) => q.type)), [COLOR_TYPE, MATH_TYPE, COLOR_TYPE]);
});
