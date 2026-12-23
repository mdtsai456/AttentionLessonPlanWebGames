import { createGame } from './eft.js';

export const players = createGame({
    mode: 'double',
    sides: [
        { root: document.querySelector('.player-1'), keys: { KeyA: 'left', KeyD: 'right' } },
        { root: document.querySelector('.player-2'), keys: { ArrowLeft: 'left', ArrowRight: 'right' } },
    ],
});
