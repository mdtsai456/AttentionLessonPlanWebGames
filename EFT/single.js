import { createGame } from './eft.js';

export const players = createGame({
    mode: 'single',
    sides: [{ root: document.querySelector('.player'), keys: { ArrowLeft: 'left', ArrowRight: 'right' } }],
});
