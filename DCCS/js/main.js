// 單人頁的入口：一位玩家，兩組按鍵都能用。

import { startGame } from './dccs.js';

const root = document.getElementById('game-root');

startGame({
  mode: 'single',
  root,
  sides: [{
    container: root,
    bindings: { rotateShape: ['ArrowLeft', 'KeyA'], rotateObject: ['ArrowRight', 'KeyD'] },
  }],
});
