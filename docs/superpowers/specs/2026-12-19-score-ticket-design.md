# 成績開局票（#147）設計

2026-12-19。對應 issue #147「同一台電腦上可以替其他學生埋偽造的待送成績」。

## 為什麼

同一台電腦上，任何人都能用開發者工具在 localStorage 埋一筆 `webgame_pending_*` 或 `dccs_pending_*`，
寫上別的學生的年級、個案編號、場域。那位學生下次在這台電腦登入時，補送（`shared/score-outbox.js`
的 `flushOnce`、DCCS `client.js` 的 `flushPending`）只用 `WebGameApi.sessionPlayer` 比對暫存**自己寫的**身分，
就用他的 token 送出；後端 `POST /api/sessions` 只檢查「成績身分 = token 身分」（`routers/sessions.py:413`），所以收下。

要達成：埋的暫存送不進資料庫；同一位學生真的玩過、之後回到同一台電腦補送，照常收。

## 目標、非目標

目標：

- 後端只收帶「開局票」的成績。票由後端在這位學生開一局時用 HMAC 簽發，綁學生、遊戲、`submissionId`。
- 跨登入補送照常：同一位學生之後回到同一台電腦，暫存帶著當初的票送出。
- 金鑰沒設定時不能靜默放行。

非目標（這張不做）：

- **不防改內容。** 這位學生自己還沒送出的暫存（有真票）若被別人改分數、起訖時間或課次，後端分不出來：
  伺服器不知道遊戲結果。票只保證「這一局是這位學生在遊戲頁開的」，同一個 `submissionId` 改內容仍會被收。
  能做到的是：不能替別人**多造**一局。
- 不檢查起訖時間是否早於開局（和 #140 伺服器收到時間一起再看）。
- 不處理被拒成績的後續（#139）。
- 不支援新舊兩把金鑰並行輪替。

## 做法比較

**A（採用）每一局一張票。** 新端點 `POST /api/sessions/ticket`。遊戲在產生這一局的 `submissionId` 時就在背景拿票（預取）；
第一次存檔時還沒拿到就再拿一次；補送（從 localStorage 讀出來的暫存）永遠不拿票，只能帶它存著的票。

**B 在 `game-lock/acquire` 的回應裡發票（issue 原本的建議）。** acquire 每頁只呼叫一次，但一頁可以玩好幾局：
「再玩一次」、從第 4 關開始的那一局都換新的 `submissionId`。票裡放不了 `submissionId`；拿掉它的話，
誰從 A 的待送暫存複製到票，就能替 A 造任意多局同一款遊戲的成績。另外 acquire 失敗時遊戲照玩（刻意不擋），不適合當存檔的前提。

**C 存檔時才拿票（不預取）。** 前端改最少，但存檔正是網路最常失敗的時候。那時拿不到票，成績只能以沒有票的狀態留在電腦，
之後永遠送不進去，等於拿掉了跨登入補送。

**D 後端資料表記下發過的 `submissionId`（不用 HMAC）。** 每局多一次資料庫寫入、多一張表；任務指定用 HMAC。

A 為什麼擋得住：拿票要這位學生的 token。token 在他登入的分頁的 sessionStorage，以及登入期間 `shared/login-share.js`
放在 localStorage 的副本（`webgame_login`；登出時刪掉，最後一個分頁關掉約 3 分鐘後也刪掉並向後端登出）。
這位學生沒在這台電腦登入時，埋暫存的人拿不到他的 token，也就拿不到他的票；
從他的真暫存複製來的票綁了那一局的 `submissionId`，換一局就驗不過。
（有人趁學生登入中直接用他的 token，等於拿到他的帳號，不在這張的範圍。）

## 票

格式：`v1.<payload>.<sig>`

- `payload`：JSON 的 base64url（不補 `=`）。
- `sig`：`HMAC-SHA256(金鑰, "v1." + payload)` 的 base64url。

JSON 欄位：

| 欄位 | 內容 |
| --- | --- |
| `g`、`c`、`s` | 年級、個案編號、場域（拿票時 token 的身分） |
| `game` | `DCCS`／`DAT`／`EFT`／`IM`／`TGame`（同 `KNOWN_GAME_NAMES`，也就是 `lessonId` 底線後的名稱） |
| `sid` | `submissionId`，正規化成小寫標準 UUID（同 `normalize_submission_id`） |
| `iat` | 發票當下的伺服器時間（Unix 秒） |

不放 `mode`、`currentDay`、`pairId`、起訖時間：見非目標。

**有效期限 30 天**，從 `iat` 起算，用伺服器時鐘（不受裝置時鐘影響）。補送常在學生下次來上課時才發生，缺課一兩週也要送得進去；
期限主要是限制一張被複製的票能用多久。過期的被拒（移到被退回清單，資料還在這台電腦）。`iat` 比伺服器現在晚 5 分鐘以上也拒。

前端把票當成不透明的字串，不解析。

## 金鑰

- 環境變數 **`SCORE_TICKET_KEY`**（命名同現有的 `ANALYSIS_API_KEY`、`ASSET_SERVICE_KEY`）。
- 至少 32 個字元（同 `service_key.KEY_MIN_LENGTH`）。由使用者自己產生、自己設在 Railway WebGames 專案的 `webgames` 服務。
  程式、PR、測試裡沒有正式金鑰；測試用固定的假金鑰。
- **沒設或太短：後端啟動失敗。** 在 `main.py` 的 `lifespan` 裡和 `validate_db_settings()` 一起檢查，丟出錯誤。
  `webgames` 服務設了 `/health` healthcheck：新版起不來時 Railway 讓舊版繼續服務，不會整站掛掉，但 #147 要等金鑰設好、重新部署才生效。
- 不選「照常啟動但拒收成績」：那段時間開的每一局都拿不到票，事後補上金鑰，那些成績也送不進去。
- 換金鑰：所有還沒送出的票一起失效，那些成績會被退回（留在電腦上可下載）。文件寫明。
- `backend/.env.example` 加一行（空值），pytest 的 `conftest.py` 設假金鑰，CI 不用改設定。

## 後端

- 新檔 `backend/score_ticket.py`：
  - `issue(grade, case_id, school, game, submission_id, now) -> str`
  - `verify(ticket, grade, case_id, school, game, submission_id, now)`：不符丟 `TicketError`（帶原因）
  - `validate_settings()`：啟動檢查
  - 比對簽章用 `hmac.compare_digest`。
- **`POST /api/sessions/ticket`**（`require_student`）：
  - body `{ "gameId": "EFT", "submissionId": "<uuid>" }`
  - `gameId` 不在 `KNOWN_GAME_NAMES` → 400；`submissionId` 不是 UUID → 400
  - 成功 200 `{ "ticket": "v1...." }`。不寫資料庫。
- **`POST /api/sessions`**：
  - `UnityGameDataRequest` 新增 `ticket: str | None`，和 `lessonId`、`data` 同層（不在 `data` 裡）。
  - 原本的授權檢查全部做完（本人身分不符 403、雙人搭檔 token 的 401／403／400）之後、寫入之前驗票：
    現有授權測試期待的狀態碼不變。沒票、簽章錯、身分／遊戲／`submissionId` 不符、過期，都回 **400**，
    `detail` 寫原因，不寫入。
  - 用 400 不用 403：前端把 401／403／408／429 當成可重試，補送會卡在這筆、擋住後面的成績；400 會照現有規則移到被退回清單。
- 重送、「第 3 關 → 第 6 關」更新照舊：同一局共用 `submissionId`，也就共用同一張票。
- **雙人：** 每位學生用自己的 token 拿自己的票，存在自己那筆成績裡。後端只驗本人那筆的票，`X-Partner-Authorization` 的搭檔檢查不變。
  把搭檔的票放進自己的成績，會因身分不符被拒。
- `game-lock` 不動。

## 前端

### 拿票（`shared/api.js`）

- `newSubmissionId(students?)`：產生 UUID（取代各遊戲產生 `submissionId` 的 `uuid()`），同時在背景替這一局拿票。
  `students` 沒給就是目前登入的每一位學生（雙人兩位），各用自己的 token；遊戲用頁面的 `window.WEBGAME_GAME_ID`。
  結果只放記憶體（不寫 storage），key 是 `submissionId` + 學生身分。拿票失敗不擋遊戲。
- `attachTicket(payload)`：記憶體裡已有這一局、這位學生的票就附在 `payload.ticket`（同步）。
- `ensureTicket(payload)`：還沒有就等背景那次，或重拿一次，最多約 3 秒；拿不到就原樣回傳。
- 規則：**只有產生這筆成績的遊戲頁**可以替它拿票；讀 localStorage 的補送不呼叫這兩個函式。

### 存檔（`shared/score-outbox.js` 的 `submit`、DCCS `client.js` 的 `submitResult`）

1. 先 `attachTicket`，再留底（`keep`），並立刻標記送出中：別的分頁的補送不會在等票時把沒票的版本送出去。
2. 還沒有票就 `ensureTicket`；拿到就更新同一筆留底。
3. 送出。票在 payload 頂層，`submitSession` 原樣送。拿不到票（斷線、逾時、拿票被拒）就不送，當成連不上：
   留底、畫面說網路不穩、可以「再試一次」。背景再等票最多 60 秒（`TICKET_LATE_MS`），晚到就補進留底，
   離開頁面後的補送也帶得到。始終沒拿到票的那筆，之後補送時被退回。開始超過 3 秒的拿票請求不再等，重拿一次。
   （原本寫「拿不到票也照送」。最終審查發現：開局沒拿到票、存檔時連線慢，票晚到而成績先送到，後端回 400，
   成績被永久退回，畫面還說再試也沒用；動物追擊令更直接收掉重試鈕。所以改成不送。）

「再試一次」會再走一次 1～3：開局時沒拿到票、存檔時網路恢復，仍拿得到。
#145 的「送出前先留底」不變：第 1 步就留底，等票期間關掉分頁，成績也在電腦上。

### 產生 `submissionId` 的地方改用 `newSubmissionId`

- 動物追擊令單人、雙人：`shared/dat-save.js` 的 `create()`。每局每位玩家一個 saver（雙人版每位玩家在
  `DAT_double/js/game.js` 的 `startGame` 各建一個，各有自己的 `playId`），所以 `create()` 多收一個 `player`，
  只預取那位玩家的票；呼叫端 `DAT_single/DAT_single.js`、`DAT_double/js/game.js` 跟著傳。
- 漂浮泡泡單人、雙人，指令出擊，勇闖迷宮單人、雙人：開新局產生 `playId` 的那一行（雙人兩位共用 `playId`，各拿各的票）。
- 賽道攔截：`dccs.js` 現在是第一次組成績時才產生 `playSubmissionId`，改成 `mountDCCS` 開局時就產生並預取（只拿這個實例那位玩家的票）。
  `client.js` 的 `withSubmissionId` 保留當備援（那種情況就在存檔時拿票）。DCCS 的 `?v=` 鏈要升（client、dccs、main、double）。

### 補送

不變：`flushOnce`、`flushPending` 照舊只送目前登入學生的暫存，送出它存著的票。沒有票或票不對的，後端回 400，
照現有規則移到 `webgame_rejected_`／`dccs_rejected_`，選遊戲頁列在「被退回」，老師可以下載。

## 賽道攔截與其他遊戲的差別

- 其他四款走 `score-outbox.js`（`webgame_pending_*`，同一局只留一筆）。賽道攔截走自己的 `client.js`
  （`dccs_pending_*`，每次存檔一個 key），頁面沒有載入 `score-outbox.js`。兩條路都要做「附票 → 留底 → 補票 → 送」。
- `score-outbox.js` 也會替 `dccs_pending_*` 補送；票放在同一個位置（`payload.ticket`），兩邊都送得出去。
- 賽道攔截產生 `submissionId` 的時機要提前到開局（見上）。

## 舊的、沒有票的暫存

不特別處理：補送照送，後端回 400，移到被退回清單。不會擋住後面的成績，資料還在電腦上，可以下載。
不靜默丟掉，因為「開局和存檔都拿不到票」的真成績也長這樣。正式庫目前沒有真實資料，#121 也寫明舊暫存不必相容。
部署當下若有瀏覽器還在用舊版 `api.js`／`score-outbox.js`，它送的成績沒有票，一樣進被退回清單。

## 會改的檔案

後端：

- 新 `backend/score_ticket.py`
- `backend/routers/sessions.py`（拿票端點、`ticket` 欄位、驗票）
- `backend/main.py`（啟動檢查）、`backend/.env.example`
- 測試：`backend/tests/conftest.py`（假金鑰、發票 helper）、新 `backend/tests/test_score_ticket.py`、`test_sessions.py`；
  其他期待 `POST /api/sessions` 成功的測試（`test_cors.py`、`test_dat_webgame_contract.py`、`test_session_checkpoint_upgrade.py`、
  `test_session_authorization.py`、`test_session_authorization_db.py`）補票。
  補票是每個測試明確呼叫 helper，不做自動補票的 client。
- 文件：新 `backend/docs/adr/0008-score-ticket.md`、`backend/docs/backend-reference.md`、`backend/README.md`、`backend/docs/unity-integration-guide.md`

前端：

- `shared/api.js`、`shared/score-outbox.js`、`shared/dat-save.js`、`DAT_single/DAT_single.js`、`DAT_double/js/game.js`
- `DCCS_single`、`DCCS_double` 的 `js/net/client.js`、`js/dccs.js`，以及 `?v=` 鏈（`main.js`、`double.js`、`index.html`）
- `EFT_single/EFT_single.js`、`EFT_double/EFT_double.js`、`IM_single/app.js`、`TGame_single/app.js`、`TGame_double/app.js`
- `shared/README.md`（「成績怎麼送」）

測試用的假後端（每個都要有拿票端點）：

- `tests/frontend/server.mjs` 和 `tests/frontend/e2e/helpers.mjs` 的 `recordWrites`（18 個測試檔用它，它自己回
  `/api/sessions`、擋掉其他寫入，拿票請求現在會被它擋掉）：都發假票 `test-ticket.<個案編號>.<遊戲>.<submissionId>`，
  `/api/sessions` 沒票或不符回 400。用到這兩個的現有測試因此都走過票的路徑。
- 各測試自己用 `page.route('**/api/sessions')` 改寫回應的（約 20 處，測特定回應如 422、500、逾時）維持原樣：
  這個 glob 不會攔到 `/api/sessions/ticket`，拿票照常由上面兩個發；它們不檢查票，票的正確性由下面新的測試負責。
- `DCCS_single/tests/helpers.mjs`、`tools/tgame-tests/suite.mjs`、`tests/e2e/helpers.js`：加拿票端點（發假票）。
- `tests/README.md`

## 測試（先寫、先看到失敗）

後端 pytest：

- `score_ticket`：發出的票驗得過；改 payload、改簽章、換金鑰、格式壞掉、版本不對都拒；身分、遊戲、`submissionId` 不符拒；
  `submissionId` 大小寫不同仍算同一張；滿 30 天拒；`iat` 在未來拒。
- 拿票端點：學生 200；沒 token 401；老師 403；未知遊戲、`submissionId` 格式錯 400。
- `/api/sessions`：沒票、偽造、別的學生的票、別款遊戲的票、別局的票、過期 → 400 且沒寫入；有效 → 201；
  同一張票重送回同一個 `sessionId`；第 3 關再第 6 關用同一張票會更新；雙人各帶自己的票 201，帶搭檔的票 400。
- 啟動：`SCORE_TICKET_KEY` 沒設或少於 32 個字元時 app 起不來。

前端單元（`tests/frontend/unit`）：

- `newSubmissionId` 替每位登入學生各拿一張票（用各自的 token、頁面的遊戲）；`attachTicket`、`ensureTicket`；
  預取失敗後存檔時會再拿；超過時間就放棄。
- `score-outbox`：留底的那筆與送出的本文都有票；沒預取到時，留底當下已標記送出中，拿到票後更新留底再送；補送從不呼叫拿票端點。

瀏覽器（新測試開頁後先 `waitForPageScripts(page)`）：

- 替別的學生埋一筆沒有票的待送成績：那位學生登入後，選遊戲頁補送被退回、列在「被退回」，假後端沒有收下。
- 學生 A 玩漂浮泡泡，存檔時網路斷掉後登出；B 登入不會送 A 的；A 再登入，補送成功，送出的票是開局拿的那張。
- 賽道攔截同樣兩則（`dccs_pending_*`）。
- 開局拿票失敗、存檔時網路恢復：存檔時補拿到票並送成功。
- 用 `server.mjs`／`recordWrites` 的現有瀏覽器測試在會驗票的假回應上全部通過（檢查這些存檔路徑都有帶票）。

## 和其他 PR 的重疊

PR #171（#154）也改 `backend/routers/sessions.py`、`backend/writes.py`、`shared/api.js`。開 PR 前若 #171 已合併就以最新 `origin/main` 為底；
還沒合併就先把 main 併進來解衝突。#140、#139 等這張合併後才做。

## 上線順序

1. 使用者自己產生金鑰（例如 `python -c "import secrets; print(secrets.token_urlsafe(48))"`），設成 `webgames` 服務的 `SCORE_TICKET_KEY`。
   設變數會讓目前的 main 重新部署一次，舊程式不讀它，沒有影響。
2. 使用者確認金鑰已設好、同意合併，才合併 PR（Railway 一合併就部署）。
3. 部署後確認 Railway 部署成功、`/health` 正常，再請使用者在正式站玩一關、存檔。

## 待使用者確認

- 除了這個 repo 的網頁遊戲，還有沒有程式（例如 `unity-integration-guide.md` 寫給的 Unity 版）在正式站直接呼叫 `POST /api/sessions`？
  有的話，部署當下它送的每筆都會被拒（400），要先和那邊協調，或另訂過渡做法；這份設計假設沒有。

## 留給實作的

- 拿票端點路徑的確切名稱、錯誤訊息文字、`ensureTicket` 的等待時間（3 秒上下）。
- 單元測試怎麼組織。
- 其他頁面的快取版本號（`?v=`）依現有慣例處理。
