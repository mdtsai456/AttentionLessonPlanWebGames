# 每局記下用了哪些素材圖（#154）設計

2026-12-19，使用者核可。

## 為什麼

要確認某一局動物追擊令（DAT）或漂浮泡泡（EFT）的刺激物，現在只能拿那一局的時間去對素材平台的異動紀錄；
遊戲因素材 API 逾時或圖片載入失敗改用內建圖片時，也沒有留下紀錄。成績不能重做，所以刺激物要跟著成績存。

## 目標

- DAT、EFT 每一局記下學生**實際看到**的圖，依出現順序：素材平台的檔名，或內建圖片。
- 記下這一局是不是因為逾時或載入失敗而改用內建圖片，以及原因。

## 不做

- 不記圖片內容雜湊（素材平台的檔名帶上傳時間，#152 之後同名不覆蓋）。
- 老師平台不顯示、分析匯出不帶這個欄位（之後要再另開）。
- DCCS、IM、TGame 不動。

## 不能發生

- 這個欄位缺少或格式不對，**不可以讓成績被拒收**（422、rejected）。格式不對就存 NULL。
- 正式庫還沒加欄位就部署新後端（寫入會因為未知欄位失敗）。

## 做法比較

1. **前端在成績裡帶 `assets`，後端驗證後存進新欄位（採用）。** 只有前端知道實際顯示了哪幾張、哪張載不到。
   `/api/assets/me` 多回一個「這次有沒有查成功」的標記，前端才分得出「老師沒上傳」和「素材服務出錯」。
2. 後端在 `/api/assets/me` 自己記：不知道圖有沒有載成功、學生看到哪幾張，也對不到之後才建立的場次。不採用。
3. 記整串準備好的圖加上看到第幾張：多知道「下一張本來是什麼」。使用者選只記實際看到的。

## 決定

- **欄位：** `dat_result`、`eft_result` 各加 `assets_used TEXT NULL`，內容是 JSON：

  ```json
  {"shown": ["cat-20261218.png", "builtin:dog.png"], "fallback": null}
  {"shown": ["builtin:rabbit.png"], "fallback": "asset-timeout"}
  {"shown": ["builtin:箭頭00.png", "builtin:箭頭01.png"], "fallback": "image-failed", "failed": ["arrow-20261218.png"]}
  ```

- **`shown`：** 依出現順序、不重複。素材平台的圖記網址路徑最後一段（解碼後）；內建圖片記 `builtin:` 加檔名。
- **`fallback`：**
  - `null`：沒有改用內建（含老師沒上傳、本來就用內建的情況）。
  - `asset-timeout`：前端 5 秒內沒拿到素材清單。
  - `asset-unavailable`：後端回報素材服務沒回應、回錯誤或沒設定；或前端請求本身失敗。
  - `image-failed`：至少一張上傳的圖載不到（錯誤或逾時），`failed` 列出這些檔名。
- **雙人：** 每位玩家的那一列記自己的圖。
- **中場存檔：** 記到存檔當下為止；第 6 關覆寫同一列時，`assets_used` 一起更新（`writes.upgrade_session_stats`）。
  從第 4 關接續的一局是另一列，各記各的。
- **後端驗證：** 只接受 DAT、EFT；`shown`、`failed` 是字串陣列、`fallback` 是上面四種之一；
  檔名長度與數量設上限。不合格就存 NULL 並記 log，成績照收。其他遊戲帶了也忽略。
- **舊資料、舊前端、暫存中的舊成績：** 沒帶 `assets` 就存 NULL。
- **上線順序：** 手動備份 → root 對 Railway 的 `AttentionLessonPlan` 與 `AttentionLessonPlan_test` 加欄位 → 合併。
  步驟寫進 `backend/README.md` 與 `backend/docs/database-schema.md`。

## 留給實作的

- `/api/assets/me` 標記欄位的名稱與位置、前端怎麼把狀態一路傳到存檔。
- DAT 換圖（升級）與 EFT 箭頭升級時記錄實際顯示的圖的位置。
- 測試：後端 pytest（驗證、寫入、覆寫、拒收不發生）、前端單元測試與既有瀏覽器測試補上 `assets`。
