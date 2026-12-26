# tools

給開發用的小工具，不是玩家會打開的頁面。

## build_manifest.py

讀 `DCCS/levels.json`，掃描 `DCCS/assets/`，寫出 `DCCS/manifest.json`。賽道攔截的單人頁與雙人頁實際載入的都是這份 manifest。

改了關卡表或素材都要重跑，並把產生的 `manifest.json` 一起 commit。同樣的輸入每次產生的內容都相同；CI 會重跑一次，結果和 commit 裡的不同就失敗。

在專案根目錄執行：

```bash
python tools/build_manifest.py
```

設定錯誤或素材不夠出題時印出原因並停止，不改 `manifest.json`。

## build_fonts.py

把 `tools/fonts/` 的完整字型切成 `shared/fonts/` 的小檔，並改寫 `shared/theme.css` 的 `@font-face`。頁面或題庫加了新字後重跑，並把切片與 `theme.css` 一起 commit（切片的檔名帶內容雜湊，由工具填，內容變了檔名就跟著變，舊的切片工具會刪掉）；標題用的小檔（`MaokenTitle`）收哪些字寫在工具的 `TITLE_TEXT`；切法與檢查見 [`shared/README.md`](../shared/README.md) 的 `fonts/`。

在專案根目錄執行（`fonttools` 與 `brotli` 只有重產字型時才要裝）：

```bash
pip install fonttools==4.69.1 brotli
python tools/build_fonts.py
```
