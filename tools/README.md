# tools

給開發用的小工具，不是玩家會打開的頁面。

## build_manifest.py

讀 `DCCS/levels.json`，掃描 `DCCS/assets/`，寫出 `DCCS/manifest.json`。賽道攔截的單人頁與雙人頁實際載入的都是這份 manifest。

改了關卡表或素材都要重跑，並把產生的 `manifest.json` 一起 commit。同樣的輸入每次產生的內容都相同；CI 會重跑一次，結果和 commit 裡的不同就失敗。

在專案根目錄執行：

```bash
python tools/build_manifest.py
```

設定錯誤會直接停止。素材不夠的關卡會標成不可玩，並出現在 manifest 的 `warnings`。

## tgame-tests

勇闖迷宮的瀏覽器回歸。需要 Node.js 20 以上與已安裝的 Google Chrome。做法、篩選條件與它不會寫入正式成績的原因，見 [`tgame-tests/README.md`](tgame-tests/README.md)。

```bash
npm ci --prefix tools/tgame-tests
npm --prefix tools/tgame-tests test
```
