import { createGame } from './dat.js';

export const players = createGame({
  mode: 'single',
  background: 'assets/background.webp',
  startHint: '將準心移到動物身上，開始作答',
  sides: [{
    root: document.querySelector('.player'),
    moveKeys: {
      ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down',
      ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
    },
    answerKeys: ['Space'],
    answerLabel: '空白鍵',
  }],
});
