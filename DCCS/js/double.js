// 雙人頁的入口：左右各一位玩家。

import { startGame } from './dccs.js';

// 雙人版沒有標題畫面，資訊列的名稱帶個案編號，避免兩位學生坐錯邊。
const [player1, player2] = window.WebGameAuth.players();

startGame({
  mode: 'double',
  root: document.getElementById('double-game'),
  sides: [
    {
      container: document.getElementById('player1-game'),
      who: `玩家一 ${player1.caseId}`,
      bindings: { rotateShape: ['KeyA'], rotateObject: ['KeyD'] },
    },
    {
      container: document.getElementById('player2-game'),
      who: `玩家二 ${player2.caseId}`,
      bindings: { rotateShape: ['ArrowLeft'], rotateObject: ['ArrowRight'] },
      // 進度條放右側，與玩家 1 左右對稱。
      progressSide: 'right',
    },
  ],
});
