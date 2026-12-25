# 分析匯出 API

外部分析平台用這個端點，一次取得一位老師所屬場域全部學生的全部遊玩紀錄。

```
GET /api/analysis/{老師帳號}+02750963/records
X-Analysis-Key: <通關碼>
```

```bash
curl -H "X-Analysis-Key: $ANALYSIS_API_KEY" \
  "https://webgames-production-a67122fc.up.railway.app/api/analysis/T001+02750963/records"
```

- 路徑裡的 `T001+02750963` 是「老師帳號+統編」，只用來指定要哪位老師的資料。老師帳號是流水號
  （`T001`、`T002`…），統編是公開資訊，所以**這串不是密碼**。
- 通關碼才是憑證，只能放在 `X-Analysis-Key` 標頭。放在網址上不會被接受（網址會留在各種紀錄裡）。
- 目前是一組通關碼，可以取任何一位老師的資料。
- 上面的網址是 Railway 站。**資料庫目前全部是 demo 用的假資料**，現在只適合串接測試。
  demo 資料清掉後，這個站會放正式收案的資料，只有代號、不含姓名（2026-12-18 決定，見 #121）；
  到時候這個端點匯出的就是真資料，通關碼要照下面「開啟、更換、關閉」保管。

## 格式變更（#196）

- 時間：原本是不帶時區的 UTC 字串（`"2026-12-21 01:00:00"`），`generatedAt` 結尾是 `+00:00`；
  現在全部是 `"2026-12-21T01:00:00Z"`。缺結束時間原本是 `""`，現在是 `null`。
- `pairId`：原本由前端產生，現在由後端推導（見下方「回應」）。欄位名稱與型別（36 字的 UUID 字串）不變。

## 取到的範圍

「老師底下的學生」是老師所屬場域（`teacher.school`）的全部學生，和老師登入後台看到的名單相同。
同一個場域的兩位老師（例如 KMU 的 `T001`、`T002`）會取到同一批資料，合併多位老師的結果時
請用 `school` + `studentKey` + `sessionId` 去重。

一次匯出裡的名冊、場次與各關統計是同一個時間點的資料（同一個資料庫交易的快照，#192）：
匯出途中剛好寫進來的成績這次不會出現，也不會出現「結束時間是第 3 關的、統計是第 6 關的」這種半新半舊的一筆。

## 回應

```json
{
  "probeId": "T001+02750963",
  "school": "KMU",
  "generatedAt": "2026-12-21T08:30:00Z",
  "studentCount": 2,
  "totalSessions": 1,
  "students": [
    {
      "studentKey": "G1_S01",
      "grade": "G1",
      "caseId": "S01",
      "sessionCount": 1,
      "records": [
        {
          "sessionId": "0b6f…",
          "gameType": "EFT",
          "mode": "double",
          "currentDay": 3,
          "startTime": "2026-12-21T01:00:00Z",
          "endTime": "2026-12-21T01:06:12Z",
          "pairId": "5d1c…",
          "receivedAt": "2026-12-21T01:06:15Z",
          "clockCorrectionSeconds": 0,
          "ticketIssuedAt": "2026-12-21T00:59:58Z",
          "stats": {
            "correctCount": 52, "wrongCount": 8, "accuracy": 0.8667,
            "duration": 372000, "stage": 6,
            "levelAccuracy": [0.9, 0.9, 0.85, 0.85, 0.8, 0.9],
            "avgReactionMs": 812.5, "questionCount": 60,
            "aimRatio": null, "focusMs": null
          }
        }
      ]
    },
    { "studentKey": "G1_S02", "grade": "G1", "caseId": "S02", "sessionCount": 0, "records": [] }
  ]
}
```

- 回應不含老師姓名與學生姓名。學生以 `studentKey`（`年級_個案編號`）識別，每次匯出都相同。
- 沒玩過的學生也會列出（`records` 是空陣列）。有場次但不在名冊裡的學生排在最後。
- 每位學生的 `records` 依開始時間由新到舊。
- 時間欄位（`generatedAt`、`startTime`、`endTime`、`receivedAt`、`ticketIssuedAt`）都是 ISO 8601 UTC、到秒、
  結尾帶 `Z`，例如 `"2026-12-21T01:00:00Z"`；沒有值是 `null`（例如未結束場次的 `endTime`）。和
  `/api/students/{studentKey}/report` 同一個格式。
- `pairId`：雙人局的識別碼，同一局的兩位學生相同，用它配對搭檔。單人場次是 `null`。
  - 由後端推導（#196），推導規則見 [`unity-integration-guide.md`](unity-integration-guide.md) §3.2。一個 `pairId` 每位學生最多一筆，
    同一對學生玩的不同局各有不同的 `pairId`。值是雜湊，看不出是哪兩位學生。
  - 搭檔那一筆沒送到（例如斷線後沒補送）時，只會有一筆帶這個 `pairId`。
  - 2026-12-25 以前開局的雙人局，若成績是之後換了搭檔才補送的，那一筆的 `pairId` 和原本搭檔那一筆對不起來，各自只有一筆。
  - 這個規則上線前寫入的雙人場次，`pairId` 是前端產生的 UUID v4，早期少數是 `null`。
    `seed.py` 產生的假資料每一筆雙人場次各有自己的 `pairId`，找不到搭檔的那一筆。
- `receivedAt`、`clockCorrectionSeconds`、`ticketIssuedAt`（#140）由後端記下，不受裝置時鐘影響，格式同 `startTime`：
  - `receivedAt`：伺服器收到這筆成績的時間。第 6 關覆寫第 3 關的那一筆是收到第 6 關的時間。
  - `clockCorrectionSeconds`：後端把裝置送來的起訖時間校正了幾秒。正值是往後移（裝置時鐘慢），負值是往前移
    （裝置時鐘快），`0` 是沒校正。`startTime`／`endTime` 已經是校正後的值。第 6 關覆寫第 3 關的那一筆，這個值是
    第 6 關那次的校正（套在 `endTime`）；`startTime` 沿用第 3 關存進來的值，兩次送出時裝置時鐘不同的話，
    `startTime` 的校正量可能不一樣。
  - `ticketIssuedAt`：開局票的簽發時間，也就是開局時的伺服器時間。裝置說斷線時開的局用頁面載入時預拿的票（#175），這個時間會早於真正開局，只能當下限。
  - 這一局真正的起訖大致落在 `ticketIssuedAt` 與 `receivedAt` 之間；離線玩、晚好幾天才送出的成績，`receivedAt`
    會比 `endTime` 晚很多。2026-12-19 之前寫入的場次，和 `seed.py` 灌的假資料，這三欄都是 `null`。
- `stats` 的欄位和 `/report` 的 `records[].stats` 相同（定義見
  [`frontend-integration-guide.md`](frontend-integration-guide.md) §2.6）。沒有明細的舊場次是 `null`。
  這個站的 DCCS `correctCount`／`wrongCount`／`accuracy` 都以「題」為單位（一題兩道閥都對才算對，
  見 [`CONTEXT.md`](../CONTEXT.md)）。
  DCCS 的 7 個細項（三種規則各自的對錯閥數與玩過的關卡，#195，見 [`database-schema.md`](database-schema.md)）
  有存進資料庫，但不在匯出裡。分析平台 2026-12-21 回覆目前不需要，需要時再加。
- 同一個課次分兩次玩完時會有兩場：`stage` 3（第 1–3 關）與 `stage` 6 且 `levelAccuracy`
  只有 3 個值（第 4–6 關）。
- **`receivedAt` 從 `2026-12-20T17:30:00Z`（台灣時間 12-21 01:30）起，動物追擊令（`DAT`）與勇闖迷宮（`TGame`）的雙人和
  單人量法相同（#188）**：雙人用單人的題目（顏色、色碼、算術範圍都一樣），勇闖迷宮雙人一進關就開始計時，
  每一題（含第一題）都有反應時間。
  - 這個時間是 Railway 部署紀錄裡 #188 上線的時間。正式庫在這前後沒有收到任何雙人紀錄（2026-12-21 查過），
    不會有上線途中用舊頁面送進來的。
  - `receivedAt` 早於這個時間或是 `null` 的雙人紀錄（`mode` 為 `double`）量法和單人不同，都是測試資料，
    不要和之後的放在一起分析。
- **動物追擊令（`DAT`）與漂浮泡泡（`EFT`）用畫面按鈕作答時，反應時間的量法改了**：原本算到放開按鈕（click），
  改成算到按下（pointerdown），和鍵盤一致。用滑鼠或觸控按畫面按鈕作答的場次，`avgReactionMs`
  會比改之前少掉「按住到放開」那一段；用鍵盤作答的不受影響。匯出裡沒有記學生用哪一種方式作答。
  - 分界是 `receivedAt` `2026-12-24T11:53:09Z`（台灣時間 12-24 19:53）：Railway 部署紀錄裡 #268 在 `webgames`
    服務換上去的時間。
  - 遊戲頁每次開啟都會向伺服器確認程式有沒有更新（`Cache-Control: no-cache`），所以只有上線當下已經開著的遊戲頁
    會把那一場用舊量法玩完。這次沒有這種場次（2026-12-24 `13:01Z` 查過）：正式庫 `assessment_result` 最後一筆的
    `received_at` 是 `2026-12-21T09:53:13Z`，12-23、12-24 沒有任何一筆（沒有 `received_at` 的列裡，
    也沒有起訖時間在 12-23 之後的）；Railway 的 HTTP 紀錄裡，`webgames` 12-24 從 `00:00Z` 到 `12:50Z`
    也沒有收到任何 `/api/` 請求。
- **動物追擊令（`DAT`）顏色題的黃字加了深色描邊（#276）**：字色是黃色（`#f5e500`）的題目，原本在題目卡上對比只有
  1.26:1，很難看清楚是哪個字；改動後字的外圍多一圈深棕色，色碼沒變。字色是黃色的題目會變得比較容易，
  其他五色與數學題的畫面沒有變。匯出裡沒有逐題的字色，所以只能用時間分前後。
  - 分界是這個改動在 `webgames` 服務換上去的時間，**上線後要補在這裡**（Railway 部署紀錄）。
- 賽道攔截（`DCCS`）與勇闖迷宮（`TGame`）同一次改動起可以點畫面操作（原本只有鍵盤），也是按下的當下算，
  反應時間的量法和鍵盤相同。
  - 賽道攔截點畫面的方式改過一次：一開始是點畫面左半邊轉形狀閥、右半邊轉物件閥（和 `←`、`→` 同一邊），
    後來改成點哪一排選項就轉哪一排，不必記哪一邊管哪一排。量法沒變，但對點畫面的學生來說題目比較容易。
    前一種從上面的分界時間起上線；後一種的分界是 `receivedAt` `2026-12-24T12:40:01Z`（台灣時間 12-24 20:40），
    Railway 部署紀錄裡 #269 換上去的時間。兩個分界之間沒有成績送進來（同一次查詢），所以匯出裡沒有用前一種方式
    玩的場次。

## 錯誤

| HTTP | 意思 |
|---|---|
| `401` | 沒帶通關碼，或通關碼不對 |
| `404` | 識別認不得（少了 `+`、統編不對、查無這位老師），或伺服器沒有開啟這個端點。不會說明是哪一項 |
| `500` | 資料庫查詢失敗 |

## 開啟、更換、關閉（專案管理者）

1. 產生通關碼：`python -c "import secrets; print(secrets.token_urlsafe(32))"`
2. 在 Railway 專案 `WebGames` 的 `webgames` 服務設定環境變數 `ANALYSIS_API_KEY`，重新部署。
3. 用非公開的管道把通關碼交給分析平台。這個 repo 是公開的，不要貼在這裡、issue 或 PR。
4. 更換：改成新的值重新部署，舊的立刻失效。關閉：刪掉這個環境變數。

少於 32 個字元的值視同沒設定。

## 存取紀錄

端點啟用後，每次匯出與每次被拒絕（通關碼錯誤、識別格式或統編不符、查無老師），都會在服務日誌寫一行（logger 名稱 `analysis.access`）。端點未啟用時回 404，不寫紀錄。例如：

```
2026-12-16 08:30:00,123 analysis.access INFO 匯出 ip=100.64.0.2 forwarded='203.0.113.7' account=T001 school=KMU students=6 sessions=41
2026-12-16 08:31:10,456 analysis.access WARNING 拒絕：通關碼錯誤 ip=100.64.0.2 forwarded='203.0.113.7' path=/api/analysis/T001+02750963/records
```

紀錄不含通關碼。`ip` 是服務看到的連線位址，在 Railway 上是平台的轉送主機；`forwarded` 是 `X-Forwarded-For` 標頭的內容（最多 200 個字元），沒有這個標頭時不寫。這個標頭呼叫者自己也能填，只供事後追查。
這個端點沒有限流：通關碼是 32 個字元以上的亂數，猜不到；懷疑外流時請直接更換。
