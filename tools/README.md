# tools

給開發用的小工具，不是玩家會打開的頁面。

## build_manifest.py

分別讀 `DCCS_single/` 與 `DCCS_double/` 的 `levels.json`，掃描各自的 `assets/`，寫出各自的 `manifest.json`。賽道攔截實際載入的是這份 manifest。

單人與雙人各有自己的關卡表與素材，改了哪一邊都要重跑。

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
