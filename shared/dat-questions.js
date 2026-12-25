// 動物追擊令的出題規則。單人、雙人都用這一份，兩種模式量的是同一件事（#188）。
// 規則是單人原本的寫法：
// - 顏色題：六色（紅、藍、綠、黃、黑、紫），一半色名與字色相同。
// - 數學題：加法 1–10 + 1–10；減法被減數 5–19，減數 1 到被減數。一半顯示正確答案，
//   另一半差 1 或 2，算出來不到 1 時改成正確答案 + 3。
(function () {
  'use strict';

  const COLOR_TYPE = '顏色判斷：色名與字色是否相同？';
  const MATH_TYPE = '數學判斷：算式答案是否正確？';
  const MATH_COLOR = '#65462f';
  const COLORS = [
    { name: '紅色', code: '#c52c35' },
    { name: '藍色', code: '#1e88e5' },
    { name: '綠色', code: '#168047' },
    // outline：字色太淺，題目卡的米色底上看不清楚（對比 1.26:1）。色碼不改，顯示時字的外圍描一圈深色（#276）。
    { name: '黃色', code: '#f5e500', outline: true },
    { name: '黑色', code: '#212121' },
    { name: '紫色', code: '#8e24aa' },
  ];

  function colorQuestion() {
    const isTrue = Math.random() < 0.5;
    const textObj = COLORS[Math.floor(Math.random() * COLORS.length)];
    let colorObj = textObj;
    if (!isTrue) {
      const otherColors = COLORS.filter((c) => c.name !== textObj.name);
      colorObj = otherColors[Math.floor(Math.random() * otherColors.length)];
    }
    return { type: COLOR_TYPE, text: textObj.name, color: colorObj.code, outline: Boolean(colorObj.outline), answer: isTrue };
  }

  function mathQuestion() {
    const isTrue = Math.random() < 0.5;
    const isAddition = Math.random() < 0.5;
    let num1, num2, actualResult;
    if (isAddition) {
      num1 = Math.floor(Math.random() * 10) + 1;
      num2 = Math.floor(Math.random() * 10) + 1;
      actualResult = num1 + num2;
    } else {
      num1 = Math.floor(Math.random() * 15) + 5;
      num2 = Math.floor(Math.random() * num1) + 1;
      actualResult = num1 - num2;
    }

    let displayResult = actualResult;
    if (!isTrue) {
      const offset = (Math.random() < 0.5 ? 1 : -1) * (Math.floor(Math.random() * 2) + 1);
      displayResult = actualResult + offset;
      if (displayResult <= 0) displayResult = actualResult + 3;
    }

    const operator = isAddition ? '+' : '−';
    return { type: MATH_TYPE, text: `${num1} ${operator} ${num2} = ${displayResult}`, color: MATH_COLOR, answer: isTrue };
  }

  // 正式模式：每題隨機，顏色題、數學題各半。
  function randomQuestion() {
    return Math.random() < 0.5 ? colorQuestion() : mathQuestion();
  }

  // 練習：顏色題、數學題輪流，2 題就是各一題，不看亂數。
  function practiceQuestions(count) {
    const generators = [colorQuestion, mathQuestion];
    return Array.from({ length: count }, (_, i) => generators[i % generators.length]());
  }

  window.DatQuestions = { COLORS, colorQuestion, mathQuestion, randomQuestion, practiceQuestions };
})();
