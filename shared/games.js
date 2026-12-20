// 前端唯一的遊戲清單（#189）。選遊戲頁、老師平台都從這裡拿，順序就是畫面上的順序。
// id 是資料夾名稱，也是後端回的 gameType；後端的清單在 backend/games.py，
// tests/frontend/unit/games.test.mjs 檢查兩邊一致。double：有沒有雙人版。
// 說明頁一律是 <id>/tutorial.html，兩種模式共用。
(function (global) {
  global.WebGameGames = Object.freeze([
    { id: "DCCS", name: "賽道攔截", double: true },
    { id: "DAT", name: "動物追擊令", double: true },
    { id: "EFT", name: "漂浮泡泡", double: true },
    { id: "TGame", name: "勇闖迷宮", double: true },
    { id: "IM", name: "指令出擊", double: false },
  ].map(Object.freeze));
})(window);
