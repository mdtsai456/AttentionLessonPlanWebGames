import { createGame } from "./tgame.js";

export const players = createGame({
  mode: "single",
  viewport: { minWidth: 600, minHeight: 450 },
  sides: [{
    root: document.querySelector(".stage"),
    character: "img/player1",
    keys: { ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right" },
  }],
});
