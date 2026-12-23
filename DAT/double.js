import { createGame } from './dat.js';

export const players = createGame({
  mode: 'double',
  background: 'assets/background-double.webp',
  startHint: '任一位玩家把準心移到動物身上，雙方同時開始',
  sides: [
    {
      root: document.querySelector('.player-1'),
      moveKeys: { KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right' },
      answerKeys: ['Space'],
      answerLabel: '空白鍵',
    },
    {
      root: document.querySelector('.player-2'),
      moveKeys: { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' },
      answerKeys: ['Enter', 'NumpadEnter'],
      answerLabel: 'Enter',
    },
  ],
});
