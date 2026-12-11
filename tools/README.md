# tools

給開發用的小工具，不是玩家會打開的頁面。

## build_manifest.py

讀 `DCCS_single/levels.json`，掃描 `DCCS_single/assets/`，寫出 `DCCS_single/manifest.json`。賽道攔截單人實際載入的是這份 manifest。

只處理單人那一份。`DCCS_double/` 有自己的關卡表與素材，這支程式不會改它。

在專案根目錄執行：

```bash
python tools/build_manifest.py
```

設定錯誤會直接停止。素材不夠的關卡會標成不可玩，並出現在 manifest 的 `warnings`。

## build_headers.mjs

產生專案根目錄的 `_headers`，讓網頁、JS、CSS、JSON、CSV 都帶 `Cache-Control: no-cache`：瀏覽器每次使用前先問伺服器，部署後學生就會拿到新版（沒變動時只回 304）。

Zeabur 的 `_headers` 只認完整路徑，`/*` 沒有作用，所以每個檔案都要列出來。**新增、改名或刪除網頁或程式檔後要重新執行**，否則 `tests/frontend` 的單元測試會失敗提醒。

```bash
node tools/build_headers.mjs           # 寫出 _headers
node tools/build_headers.mjs --check   # 只檢查是否最新
```

## tgame-tests

勇闖迷宮的瀏覽器回歸。需要 Node.js 20 以上與已安裝的 Google Chrome。做法、篩選條件與它不會寫入正式成績的原因，見 [`tgame-tests/README.md`](tgame-tests/README.md)。

```bash
npm ci --prefix tools/tgame-tests
npm --prefix tools/tgame-tests test
```
