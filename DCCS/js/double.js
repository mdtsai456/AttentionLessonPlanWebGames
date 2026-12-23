// 雙人頁的入口：左右各一位玩家。背景由 css/double.css 畫，引擎不畫。

import { startGame } from './dccs.js';

// 雙人版沒有標題畫面，所以兩側面板各自標出是哪位學生。
window.WebGameAuth.players().forEach(({ caseId }, index) => {
  document.getElementById(`player${index + 1}-case`).textContent = `玩家 ${index + 1}：${caseId}`;
});

startGame({
  mode: 'double',
  root: document.getElementById('double-game'),
  sides: [
    {
      container: document.getElementById('player1-game'),
      bindings: { rotateShape: ['KeyA'], rotateObject: ['KeyD'] },
      backgroundKey: null,
    },
    {
      container: document.getElementById('player2-game'),
      bindings: { rotateShape: ['ArrowLeft'], rotateObject: ['ArrowRight'] },
      backgroundKey: null,
      // 進度條放右側，與玩家 1 左右對稱。
      progressSide: 'right',
    },
  ],
});
