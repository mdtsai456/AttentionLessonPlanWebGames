// 前端唯一的遊戲清單（#189）。選遊戲頁、老師平台都從這裡拿，順序就是畫面上的順序。
// id 是資料夾名稱，也是後端回的 gameType；後端的清單在 backend/games.py，
// tests/unit/games.test.mjs 檢查兩邊一致。double：有沒有雙人版。
// poster：選遊戲頁與說明頁的海報，在 shared/posters/，檔名跟著內容變（換圖就換檔名）。
// 說明頁一律是 <id>/tutorial.html，兩種模式共用。
(function (global) {
  global.WebGameGames = Object.freeze([
    { id: "DCCS", name: "賽道攔截", double: true, poster: "DCCS.bf57989b.webp" },
    { id: "DAT", name: "動物追擊令", double: true, poster: "DAT.37a4fd6c.webp" },
    { id: "EFT", name: "漂浮泡泡", double: true, poster: "EFT.6fdd2d0c.webp" },
    { id: "TGame", name: "勇闖迷宮", double: true, poster: "TGame.cfa01f49.webp" },
    { id: "IM", name: "指令出擊", double: false, poster: "IM.14486b5e.webp" },
  ].map(Object.freeze));
})(window);
