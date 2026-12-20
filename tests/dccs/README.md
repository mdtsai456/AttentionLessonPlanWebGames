# DCCS 瀏覽器回歸測試

測試 `DCCS/` 的單人頁（`single.html`）與雙人頁（`double.html`）。需要 Node.js 22 以上（`npm run test:unit` 的 `*.test.mjs` 由 `node --test` 自己展開，Node 21 起才支援）。和其他瀏覽器測試共用根目錄的 `package.json` 與 `playwright.config.mjs`（`dccs` 這個 project），在根目錄執行：

```bash
npm ci
npx playwright install chromium
npx playwright test --project=dccs
```

Playwright 會自動啟動共用的假後端（[`../support/server.mjs`](../support/server.mjs)），頁面、登入驗證、成績開局票與成績都由它回應；學生是共用的 `PLAYER1`、`PLAYER2`（[`../support/helpers.mjs`](../support/helpers.mjs)）。`helpers.mjs` 的 `setup()` 記下遊戲送出的成績，可以模擬後端很慢、失敗或一直不回應，測試結束時檢查每筆成績都帶本人這一局的票。測試不會寫入正式後端或資料庫。關卡推進工具也在 `helpers.mjs`。

引擎單元測試（出題、整場關卡推進、按鍵計數）不需要瀏覽器。根目錄的 `npm run test:unit` 會跑這個資料夾所有的 `*.test.mjs`，包括 HUD 進度條左右位置（`hud.test.mjs`）；只跑這幾個：

```bash
node --test "tests/dccs/*.test.mjs"
```

預設透過遊戲既有的 `?sessionSeconds=60` 除錯參數，將每關縮成 10 秒；正式關卡設定與素材維持原樣。這個參數只在本機開發（`localhost`、`127.0.0.1`、`[::1]`）時生效，測試伺服器在本機（`127.0.0.1`）；正式站會忽略它（`debug-params.test.mjs`）。

以正式長度（每關 60 秒）驗證雙人繼續操作及單／雙人整場流程：

```bash
DCCS_FULL_LENGTH=1 npx playwright test --project=dccs --grep '共用遮罩關閉|打完全場'
```

若要讓所有流程都跑正式長度，拿掉 `--grep`。這種設環境變數的寫法在 Windows 要用 Git Bash。

## 驗證內容

- 六關都能出題，`manifest.json` 與 `levels.json` 一致，整場打到第 6 關。
- 單／雙人頁的每支 DCCS 模組只用一種網址載入，不會變成兩份模組（`module-instances.spec.mjs`）。
- 圖片載入（單／雙人）：顯示進度（已載入／總張數）；失敗一次自動重試、學生看不到錯誤；重試後仍失敗或連線卡住（約 30 秒逾時）時顯示中文錯誤與「重新載入」按鈕，按下後可正常進入；非載入失敗的錯誤不顯示該按鈕。逾時、重試、decode() 不 settle 等細節由 `assets.test.mjs` 單元測試驗證。
- 目標通過閥門那一幀才按的鍵不影響答案，也不計入 `slotsRotated`。
- 單／雙人第 3 關中場休息的滑鼠與空白鍵操作。
- 中場休息期間計時暫停，繼續後遮罩消失、離頁保護恢復。
- 單人 A/D 與方向鍵可作答；雙人各自操作，按鍵與反應時間確實記入第 4 關。
- 整場結束與提前返回大廳時的成績筆數、關卡範圍，以及雙人兩位共用的 submissionId。
- 單／雙人「離開」先在頁面內確認：取消不送任何成績、遊戲照常，之後打完全場只送全場成績；確定後送一次檢查點（第 1 關則不送）再回大廳，且不跳瀏覽器的離開詢問。連點、存檔中再按、全場成績送出中再按都不重送。確定後存檔期間賽道不前進、轉動鍵不記也不排隊；後端不回應時仍在 15 秒後逾時、暫存並回大廳。單人整場結束、成績送出中確定離開，會等送完才導頁（不中斷請求）。
- 中場「返回遊戲大廳」不詢問，也不跳瀏覽器的離開詢問。
- 雙人左右面板各自顯示該側玩家的個案編號。
- 延遲送出、返回大廳連點、斷線與後端一直無回應；15 秒逾時後暫存成績。
- 成績本文讀取逾時、暫存重送成功後刪除、暫時性錯誤保留及永久拒絕保留供人工處理；遊戲暫停中送出仍會逾時；遊戲的 `submissionId` 是 `mountDCCS` 開局時用 `WebGameApi.newSubmissionId(student)` 產生的（`js/dccs.js`），`client.spec.mjs` 測的是 `submitResult` 收到沒有 `submissionId` 的成績時才自己補，用 `WebGameApi.uuid()`（測試頁先載入 `shared/api.js`）。#145：送出前就先暫存（請求還在路上時已在待送，成功才刪、失敗只留一筆）；送出期間的 `webgame_sending_` 標記讓補送跳過那一筆，過期的標記不算；送出期間交給 `trackSave`。單／雙人中場第 3 關還在送時已在本機待送、關分頁會先問，送完就清掉（`midway-save.spec.mjs`）。
- 成績開局票（#147，`ticket.spec.mjs`）：單人開局就用本人的登入拿這一局的票，雙人各用自己的登入拿；送出的成績與送失敗留在這台電腦的暫存都帶自己這一局的票；頁面載入時預拿的幾局（#175）也都是本人、這款遊戲的票。`client.spec.mjs` 另測拿不到票時不送、回傳連不上，票晚到就補進暫存；斷線時背景重拿到網路回來，等票期間每次重試前把送出中標記重新計時；失敗訊息不說下次登入時補送（#175）。
- 單人結算畫面：成績送出中「返回遊戲大廳」停用，送完才能按，一按就回大廳（`result-lobby.spec.mjs`）。
- 瀏覽器禁止本機儲存時，送出模組仍能回傳失敗結果。
- `DCCS_duration`（2026-10-20 起為遊戲時鐘的實際遊玩時間）：單／雙人沒中斷時 `endTime − startTime` 與 `duration` 相差不到 1 秒，中場檢查點算到第 3 關結束當下（`midway-save.spec.mjs`、`double-leave.spec.mjs`）。
- 同一個課次已完成前半（`second-half.spec.mjs`，模擬學生報表 `/api/students/{key}/report`）：單／雙人一進場就是第 4 關、沒有中場，打完只送 stage 6（新的 `submissionId`、`levelsPlayed` 為 `4,5,6`、`levelAccuracy` 3 個值、題數與 `duration` 只算後半）；第 4、5 關離開什麼都不送；全場成績送出中離開照樣等送完；報表還沒回來時先顯示載入畫面（單人的「離開」照樣能用、什麼都不送），報表晚 2 秒才回來照樣從第 4 關開始；報表沒有紀錄、已有 stage 6、只有別的模式／課次／遊戲、雙人只有一位符合，都從第 1 關開始。本機還有第 3 關暫存（`dccs_pending_*`）時，先補送完才查報表、從第 4 關開始（#150）。`engine.test.mjs` 另測 Track 的 `startLevelIdx` 與 `levelAccuracy` 從第一個有玩的關卡起算。`helpers.mjs` 沒設 `student{n}_key`，其他測試不讀報表，照舊從第 1 關開始。

操作截圖存於根目錄的 `.context/`；失敗時的 trace 存於 `test-results/`。

## 測試範圍與既有問題

登入與成績由假後端回應，因此不代表正式環境的登入、資料庫寫入或部署已通過驗證。瀏覽器停用本機儲存時，無法保證失敗成績可保存。

`SITE_ROOT` 可指定修正前的程式根目錄，`E2E_PORT` 可更換測試埠（見 [`../README.md`](../README.md) 的「執行」）。用同一組測試驗證修正前版本時，「共用遮罩關閉」案例應失敗。
