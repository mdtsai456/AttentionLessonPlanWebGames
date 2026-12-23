import { createGame } from "./tgame.js";

export const players = createGame({
  mode: "double",
  viewport: { minWidth: 700, minHeight: 500, landscape: true },
  sides: [
    {
      root: document.querySelector('[data-player="p1"]'),
      character: "img/player1",
      keys: { KeyA: "left", KeyD: "right" },
      label: "玩家一",
    },
    {
      root: document.querySelector('[data-player="p2"]'),
      character: "img/player2",
      keys: { ArrowLeft: "left", ArrowRight: "right" },
      label: "玩家二",
    },
  ],
});
