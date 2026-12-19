# 後端 API + 資料庫結構總覽

一站式參考文件：現在有哪些 API、每支要不要登入、資料庫長什麼樣子。給自己、前端、
Unity、廠商快速對照用。**精確定義以程式碼為準**——API 是 `routers/*.py`，
資料庫是 [`tests/schema.sql`](../tests/schema.sql)（正式庫與測試庫都照這份建）；
這份文件是兩者的濃縮整理，程式改了這份可能會晚一步更新。

- 前端要串接的詳細規格（含 request/response 完整 JSON 範例）：
  [`frontend-integration-guide.md`](frontend-integration-guide.md)
- 資料庫的完整 ER 圖與關係推演過程：[`database-schema.md`](database-schema.md)
- 帳密登入為什麼長這樣（決策脈絡）：
  [`adr/0004-teacher-student-password-login.md`](adr/0004-teacher-student-password-login.md)
- Unity 對接細節：[`unity-integration-guide.md`](unity-integration-guide.md)

最後更新：2026-12-19。

---

## 1. API 端點總覽

「驗證」欄的意思：

| 標示 | 意思 |
|---|---|
| 公開 | 不用帶 `Authorization`，誰都能打 |
| 老師 | 要帶 `Authorization: Bearer <token>`，且該 token 必須是老師登入拿到的；查別場域一律 `403` |
| 老師或學生 | 老師 token（限自己場域）或學生 token（限自己）都可以，403 規則同上 |

### 1.1 系統

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| GET | `/health` | 公開 | 存活檢查，回 `{"status":"ok"}` |
| GET | `/` | 公開 | 根路徑，回基本資訊 |
| GET | `/docs` | 預設關閉 | Swagger UI 互動式文件（連同 `/redoc`、`/openapi.json`）。環境變數 `API_DOCS=1` 才開，正式站不設 |
| GET | `/demo` | 公開 | 舊入口，轉址（`307`）到 `/app/Teacher_platform/index.html` |

### 1.2 帳密登入（`routers/auth.py`）

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| POST | `/api/auth/teacher/login` | 公開 | body `{account, password}`。成功回 `{token, teacherId, teacherName, school, expiresAt, expiresIn}`；失敗 `401`；同帳號 15 分鐘內錯 10 次 `429`；同時登入的人太多 `503` |
| POST | `/api/auth/student/login` | 公開 | body `{account, password}`。成功回 `{token, studentKey, grade, caseId, school, expiresAt, expiresIn}`；失敗 `401`；同帳號 15 分鐘內錯 10 次 `429`；同時登入的人太多 `503` |
| POST | `/api/auth/student/pair-login` | 公開 | 雙人登入。body `{students: [{account, password}, {account, password}]}`（剛好兩位）。兩位都核對通過，才在同一個交易裡替兩位接手登入，成功回 `{students: [單人登入的回應 ×2]}`。任一位失敗時兩位都不接手，原本在別處的登入不受影響；錯誤同單人登入（`401`／`429`／`503`／`500`），多一個 `player`（`1` 或 `2`）。依序核對，學生 1 失敗就不核對學生 2。兩格同一個帳號 `400`（見 [ADR-0005](adr/0005-block-duplicate-login.md) 的 2026-12-19 修訂） |
| POST | `/api/auth/logout` | 公開（帶 token 才有作用） | 登出當前 token；找不到 token 也回 `204`（冪等） |
| GET | `/api/auth/me` | 老師或學生 | 由 token 查身分：`{role, school, expiresAt, expiresIn, …}`，`Cache-Control: no-store` |
| POST | `/api/auth/heartbeat` | 老師或學生 | 使用者仍在操作時延長登入：到期時間延到「現在 + 30 分鐘」，最多到登入後 8 小時，不會縮短。回 `{expiresAt, expiresIn}`；無效或已過期 `401` |

`expiresAt` 是伺服器時鐘的到期時間；`expiresIn` 是剩餘秒數（登入回應固定 1800；之後靠 heartbeat 延長）。前端
以「收到回應的本機時間 + `expiresIn`」算自動登出時間，裝置時鐘快慢不影響登入長度。
帳號不存在，或帳號存在但 `password_hash` 是空的／NULL／格式錯誤／演算法不符／迭代次數不合法時，
後端都會改對一組假雜湊跑一次 PBKDF2 並回登入失敗，「帳號不存在」與「密碼錯誤」回應時間相同。

登入不會拖住其他 API（`login_throttle.attempt`，#148）：已鎖定的帳號不排隊、直接 `429`；同時處理中的登入
（含排隊等帳號鎖、等 PBKDF2 名額的）最多 16 個，超過的立刻 `503`，排隊合計超過 3 秒也 `503`。
所有端點都是同步的，共用 AnyIO 預設的 40 條工作執行緒，登入最多占 16 條。`503` 沒有核對密碼，不算失敗次數。
帳號是連號的，有心人可以把整份名單一起鎖住；學生由老師解除，老師等 15 分鐘，或由維護者重啟服務清掉。

`account` 是後端另外指派的**全域唯一**帳號（老師 `T001`、學生 `S001` 這種格式），
**不是**老師姓名或 `studentKey`——兩者都只在單一 `school` 內唯一，撐不住不選場域、
單靠帳號查到唯一一個人的登入表單。帳號由管理者用 `seed_directory.py`／
`manage_passwords.py` 指派，見 §3.4。

### 1.3 場域／老師名錄（`routers/directory.py`）

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| GET | `/api/schools` | 老師 | 場域清單（`school` 代碼 + `displayName`），依 `sort_order` 排序 |
| GET | `/api/schools/{school}/teachers` | 老師 | 自己場域的老師清單（`teacherId` + `name`）。別的場域（含不存在的）回 `403` |
| GET | `/api/me/students` | 老師 | **登入後請用這支**：老師名下（＝其場域全部）學生概況，身份完全來自 token，不接受任何參數 |
| POST | `/api/me/students/{studentKey}/unlock-login` | 老師 | 解除自己場域某位學生的登入鎖定（密碼錯太多次的暫停登入）。回 `{wasLocked: true/false}`，沒被鎖也回 `200`；場域只取自 token，別的場域的學生回 `404`。每次解除都寫一筆 log（`auth.unlock`）。 |
| GET | `/api/me/rejected-scores` | 老師 | 自己場域還沒處理的「被退回的成績」回報（#139，`routers/rejected_scores.py`），新到舊最多 200 筆。回 `{school, total, rejected: [{id, studentKey, account, gameType, mode, currentDay, stage, playedAt, status, reason, reportedAt}]}`，`total` 是全部沒處理的筆數。場域只取自 token |
| POST | `/api/me/rejected-scores/{id}/resolve` | 老師 | 標記一筆被退回的成績已處理，從清單拿掉。回 `{resolved: true}`；已經處理過回 `{resolved: false}`；不存在或別的場域回 `404`。每次標記寫一筆 log（`rejected_scores`） |
| GET | `/api/teachers/{teacherId}/students` | 老師（限本人） | 同上，舊端點，保留給相容用途（舊測試）。`teacherId` 不是自己的 token → `403`；查無此老師 → `404`（理論上打不到，因為 token 一定對應存在的老師） |

### 1.4 學生資料（`routers/students.py`）

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| GET | `/api/students` | 老師 | `?school=` 選填，不給預設自己的場域；帶了不同場域 → `403`（不是查全部場域） |
| GET | `/api/students/{studentKey}/sessions` | 老師或學生 | 場次清單（輕量版，無成績數字）。`?school=` 必填，`?game_type=`／`?mode=` 選填 |
| GET | `/api/students/{studentKey}/report` | 老師或學生 | ★主要端點：場次明細＋各遊戲彙總＋趨勢序列。參數同上 |

`studentKey` 格式是 `grade_caseId`（例 `G1_S03`），格式錯回 `400`。

### 1.5 遊戲清單（`routers/sessions.py`）

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| GET | `/api/games` | 公開 | 靜態遊戲清單 `{games:[{gameType, doubleCapable}]}`，固定 5 項（`DAT`/`DCCS`/`EFT`/`IM`/`TGame`），`doubleCapable` 標記是否有雙人版 |

### 1.6 Unity 寫入（`routers/sessions.py`）

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| POST | `/api/sessions` | 學生（本人） | 接收 Unity GameData，寫入一場遊戲結果，成功回 `201 {sessionId}`。`data.grade`／`caseId`／`school` 必須是 Authorization 本人；雙人另帶 `X-Partner-Authorization`（見 `unity-integration-guide.md`）。核心 stat 不是有限數字（`NaN`／`Infinity`／陣列／物件）回 `400`。動物追擊令與漂浮泡泡另帶 `data.assets`（這一局看到的素材圖，見 2.3 的 `assets_used`）；沒帶或格式不對都照收成績，該欄存 NULL。payload 頂層要帶開局拿的 `ticket`（成績開局票，見 [ADR-0008](adr/0008-score-ticket.md)）：沒有、簽章錯、身分／遊戲／`submissionId` 不符、超過 30 天都回 `400`（`detail` 是 `缺少成績票`／`成績票無效`／`成績票與這筆成績不符`／`成績票已過期`），不寫入 |
| POST | `/api/sessions/rejections` | 學生 | 那台電腦回報一筆被後端退回（`400`、`409`、`422` 等）的成績（#139，`routers/rejected_scores.py`）。本文是那筆成績的摘要 `{lessonId, submissionId, mode, currentDay, stage, endTime, status, reason}`，欄位都可省略、格式不對的存 NULL，不回 `422`。身分只取 token。同一位學生、同一款遊戲、同一個 `submissionId` 只留一列：再回報就更新原因與較高的關卡，已處理的那一列在關卡比原本高時重新列出。回 `201 {recorded: true}`；這位學生已有 50 筆沒處理時不存、回 `{recorded: false}`。不存成績內容 |
| POST | `/api/sessions/ticket` | 學生 | 開一局時拿這一局的成績開局票：本文 `{gameId, submissionId}`，回 `200 {ticket}`，不寫資料庫。票綁這位學生、遊戲與 `submissionId`，30 天內有效。`gameId` 不是五款遊戲之一、`submissionId` 不是 UUID 回 `400`。環境變數 `SCORE_TICKET_KEY`（簽章金鑰，至少 32 個字元）沒設時後端不啟動 |

### 1.7 遊戲鎖、手錶專心判定與學生素材

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| POST | `/api/game-lock/acquire` | 學生 | 取得某款遊戲的鎖；同帳號另一個分頁正在玩時拿不到（`routers/game_lock.py`，見 [ADR-0006](adr/0006-game-lock.md)） |
| POST | `/api/game-lock/heartbeat` | 學生 | 遊玩中定期延長鎖，成功回 `204` |
| POST | `/api/game-lock/release` | 學生 | 離開遊戲時釋放鎖，回 `204` |
| GET | `/api/attention/me` | 學生 | 轉發手錶服務的專心判定（`routers/attention.py`）。手錶受試者代號是學生的登入帳號（`S001`…），不是場域內的個案編號。位址與金鑰來自 `WATCH_API_BASE`、`WATCH_API_KEY`，沒設位址就不對外呼叫。手錶服務連不上、拒絕金鑰或沒設定時仍回 `200`、`result` 0，`reason` 分別說明，並在伺服器日誌記一行 |
| GET | `/api/assets/me` | 學生 | 轉發素材服務的學生素材清單（`routers/assets.py`），動物追擊令與漂浮泡泡用。素材編號是學生的登入帳號（`S001`…），不是場域內的個案編號。位址來自 `ASSET_API_BASE`，沒設就不對外呼叫。回應是 `{"available": true, "DAT": {"assets": {"files": [...]}}, "EFT": {...}}`：結構同素材服務，相對路徑補成素材服務底下的完整網址，不含 `studentId`。素材服務連不上、拒收帳號（回 `400`，只在帳號格式不對時發生）、回應不是 JSON 物件、學生沒有登入帳號或沒設定時仍回 `200` 和空清單，但 `available` 是 `false`；原因只記在伺服器日誌，日誌不記帳號。前端靠 `available` 分辨「老師沒上傳」（`true`、空清單）和「素材服務出錯」，記進成績的 `assets_used`（#154） |
| GET | `/api/analysis/{老師帳號}+02750963/records` | 通關碼（`X-Analysis-Key`） | 給外部分析平台：老師所屬場域全部學生的全部遊玩紀錄，雙人場次附 `pairId`，不含老師姓名。環境變數 `ANALYSIS_API_KEY` 沒設或少於 32 個字元時回 `404`。詳見 [`analysis-export.md`](analysis-export.md) |
| POST | `/api/service/asset-login` | 金鑰（`X-Asset-Service-Key`） | 給素材平台的伺服器核對老師帳號密碼（`routers/asset_service.py`，見 [ADR-0007](adr/0007-asset-platform-teacher-login.md)）。不建立 WebGames 的登入，失敗次數和老師登入共用同一把鎖。成功回 `{teacherAccount, teacherName, school, students: [{account, grade, caseId}]}`；帳號密碼錯 `401`、被鎖 `429`、同時登入的人太多 `503`（和老師登入共用同一個上限）。環境變數 `ASSET_SERVICE_KEY` 沒設、少於 32 個字元或金鑰不對時一律回 `404` |

### 1.8 通用錯誤

| 狀況 | HTTP | body |
|---|---|---|
| 帳號或密碼錯 | `401` | `{"detail":"帳號或密碼錯誤"}` |
| 同帳號密碼錯太多次 | `429` | 老師：`{"detail":"密碼錯誤次數太多，請 N 分鐘後再試"}`；學生：`{"detail":"密碼錯誤次數太多，請找老師解除鎖定，或 N 分鐘後再試"}`。`Retry-After` 標頭為秒數 |
| 同時登入的人太多（登入端點、`/api/service/asset-login`） | `503` | `{"detail":"目前登入的人太多，請稍後再試"}`，`Retry-After: 3`。沒有核對密碼，不算一次失敗 |
| 請求本文超過 64 KiB（所有端點） | `413` | `{"detail":"請求內容太大"}`。成績本文約 1 KB；`score-outbox.js` 把 `413` 當成永久拒絕、不再重送，上限要一直遠大於正常的成績 |
| 沒帶 token／token 過期或無效 | `401` | `{"detail":"請重新登入"}` |
| 查到不屬於自己的資料 | `403` | `{"detail":"無權查看其他場域資料"}` |
| `studentKey` 格式錯 | `400` | `{"detail":"studentKey 格式應為 G1_S03（grade_caseId）"}` |
| 資料庫查詢／寫入失敗 | `500` | `{"detail":"資料庫查詢失敗"}`（`POST /api/sessions` 寫入失敗時是 `資料庫寫入失敗`；不含細節，完整例外只寫進 server log） |
| 少必填 query | `422` | FastAPI 內建驗證錯誤結構 |

---

## 2. 資料庫結構總覽（MariaDB，12 張表）

完整 ER 圖見 [`database-schema.md`](database-schema.md)；這裡列出每張表現在的完整欄位。

### 2.1 參照資料（人工維護，量少）

**`school`** — 場域清單

| 欄位 | 型別 | 說明 |
|---|---|---|
| `school` PK | varchar(100) | 場域代碼，如 `KMU`、`NTHU-01` |
| `display_name` | varchar(100) | 顯示名稱 |
| `sort_order` | int | 下拉排序 |

**`teacher`** — 老師名錄

| 欄位 | 型別 | 說明 |
|---|---|---|
| `teacher_id` PK | int AUTO_INCREMENT | |
| `name` | varchar(50) | 老師姓名，`UNIQUE(school, name)`——只在場域內唯一 |
| `school` FK→`school` | varchar(100) | 所屬場域 |
| `password_hash` | varchar(255) | pbkdf2 雜湊，預設空字串（尚未指派） |
| `account` | varchar(20) NULL, UNIQUE | 登入帳號，全域唯一，格式 `T001`（見 §1.2） |

**`student`** — 學生名冊

| 欄位 | 型別 | 說明 |
|---|---|---|
| `grade`,`case_id`,`school` PK | varchar | 複合主鍵；`(grade, case_id)` 每場域都會重複，故不能單獨當帳號 |
| `school` FK→`school` | varchar(100) | |
| `password_hash` | varchar(255) | 同上 |
| `student_id` | int AUTO_INCREMENT, UNIQUE | 純粹為登入帳號加的代理鍵，不影響原本複合主鍵/外鍵 |
| `account` | varchar(20) NULL, UNIQUE | 登入帳號，全域唯一，格式 `S001` |

### 2.2 登入憑證

**`login_session`** — 帳密登入後發的 token（故意不叫 `session`，避免跟下面的「遊戲場次」搞混）

| 欄位 | 型別 | 說明 |
|---|---|---|
| `token` PK | varchar(64) | `Authorization: Bearer` 帶的 token 的 SHA-256（hex 64 字元，`auth.token_digest`）。不存原本的 token |
| `subject_type` | enum('teacher','student') | |
| `teacher_id` FK→`teacher` | int NULL | 老師登入才填 |
| `grade`,`case_id`,`school` FK→`student` | varchar NULL | 學生登入才填 |
| `created_at`／`expires_at` | datetime | 閒置 30 分鐘過期（heartbeat 延長，最多到 `created_at` + 8 小時） |

**`game_lock`** — 同一位學生的同一款遊戲，同時只讓一個分頁玩（見 [ADR-0006](adr/0006-game-lock.md)）

| 欄位 | 型別 | 說明 |
|---|---|---|
| `grade`,`case_id`,`school`,`game_id` PK | varchar | 前三欄 FK→`student`，`ON DELETE CASCADE` |
| `lock_id` | varchar(64) | 持有鎖的分頁 |
| `acquired_at`／`heartbeat_at` | datetime | 取得時間／最後一次心跳 |

### 2.3 遊戲資料

**`assessment_result`** — 場次索引（一場 = 一列）

| 欄位 | 型別 | 說明 |
|---|---|---|
| `grade`,`case_id`,`school`,`uuid` PK | varchar | 前三欄 FK→`student` |
| `start_time`／`end_time` | datetime | 未結束時 `end_time` 為 NULL（API 回應轉成 `""`） |
| `game_type` | varchar(20) | `DAT`／`DCCS`／`EFT`／`IM`／`TGAME` |
| `mode` | enum('single','double') | 預設 `single` |
| `pair_id` | varchar(36) NULL | 雙人局的兩筆共用；後端只存，僅分析匯出會回傳 |
| `current_day` | int | 第幾個施測日 |
| `received_at` | datetime NULL | 伺服器收到這筆成績的時間（UTC，#140）；第 6 關覆寫時更新。僅分析匯出回傳 |
| `clock_correction_seconds` | int NULL | 起訖時間校正了幾秒（正值往後移＝裝置時鐘慢）。和 `received_at` 一起更新；第 6 關覆寫時是第 6 關那次的校正，`start_time` 沿用第 3 關的 |
| `ticket_issued_at` | datetime NULL | 開局票的簽發時間（UTC），即開局時的伺服器時間 |

**`dat_result`／`dccs_result`／`eft_result`／`im_result`／`tgame_result`** — 各遊戲細部成績

五張表結構相同的核心 5 欄 + 5 個可為 NULL 的共同欄位 + 各自專屬欄位：

| 共同欄位 | 型別 | 說明 |
|---|---|---|
| `grade`,`case_id`,`school`,`uuid` PK | varchar | FK→`assessment_result`，`ON DELETE CASCADE` |
| `correct_count`／`wrong_count` | int | |
| `accuracy` | double | 0–1 |
| `duration` | double | 毫秒 |
| `stage` | int | 打到第幾關（0–6） |
| `level_accuracy` | varchar(64) NULL | 每一關的正確率，逗號分隔；API 回成 `levelAccuracy` 陣列 |
| `avg_reaction_ms` | double NULL | 平均反應時間（毫秒）→ `avgReactionMs` |
| `question_count` | int NULL | 題數 → `questionCount`；指令出擊不送 |
| `aim_ratio` | double NULL | 動物追擊令的瞄準比例 → `aimRatio` |
| `focus_ms` | double NULL | 動物追擊令的準心重疊時間（毫秒）→ `focusMs` |

專屬欄位數：`dat_result` +13、`dccs_result` +7、`eft_result` +10、`im_result` +11、
`tgame_result` +1（`TGame_obstacleHitCount`）。目前 API 不回傳這些專屬欄位，只回
上表的核心 5 欄與 5 個共同欄位（見 `models.GameStats`）。

`dat_result`、`eft_result` 另有 `assets_used`（text NULL，2026-12-19 加入，#154）：這一局看到的素材圖，
JSON 字串，例如 `{"shown":["貓-20261218.png","builtin:dog.png"],"fallback":null}`。`shown` 依出現順序、
不重複，上傳的圖記檔名，內建圖片記 `builtin:` 加檔名；`fallback` 是改用內建圖片的原因
（`asset-timeout`、`asset-unavailable`、`image-failed` 或 `null`）；`failed` 是載不到的上傳圖，空的不存。
由 `POST /api/sessions` 的 `data.assets` 驗證後寫入（`assets_used.py`），格式不對存 NULL：`shown`、`failed` 各最多 50 個、
每個最多 255 字，檔名編不出 UTF-8（半個 emoji）或整筆超過 text 欄位的 65,535 bytes 也算格式不對。API 與匯出目前都不回傳。

**`rejected_score`** — 被後端退回的成績的回報（2026-12-19 加入，#139）。不存成績內容

| 欄位 | 型別 | 說明 |
|---|---|---|
| `id` PK | int AUTO_INCREMENT | 老師標記已處理時用 |
| `grade`,`case_id`,`school` FK→`student` | varchar | 回報的學生（取自 token），`ON DELETE CASCADE` |
| `game_type` | varchar(20) | 存法同 `assessment_result.game_type`；認不得的照原字串，沒帶存 `未知` |
| `mode` | enum('single','double') | |
| `submission_id` | varchar(36) NULL | 和前三欄、`game_type` 一起 `UNIQUE`：同一局只留一列 |
| `current_day`／`stage`／`played_at` | int／int／datetime NULL | 被退回那筆的施測日、關卡、結束時間 |
| `status`／`reason` | int／varchar(255) NULL | 退回的 HTTP 狀態碼與原因（後端回的 `detail`） |
| `reported_at` | datetime | 第一次回報的伺服器時間；再回報不動 |
| `resolved_at`／`resolved_by` | datetime／int NULL | 老師標記已處理的時間與 `teacher_id` |

### 2.4 關係一句話版

```
school ──┬── teacher（同場域老師看同場域全部學生，靠 school 字串推導，無中介表）
         └── student ──┬── assessment_result ── 五張 *_result（依 game_type 分流）
                       └── rejected_score（被退回成績的回報，老師標記已處理）
teacher ──┐
          ├── login_session（老師/學生登入後各自的 token，互斥：一筆只填其中一組 FK）
student ──┘
```

完整 ER 圖（含每個外鍵的行為說明）見 [`database-schema.md`](database-schema.md)。

---

## 3. 快速對照

### 3.1 模組 → 檔案

| 檔案 | 職責 |
|---|---|
| `main.py` | 建立 app、掛載所有 router、CORS 設定、安全標頭（含 HSTS）、採用 `X-Forwarded-Proto` 的協定、舊網址轉址、`/app` 靜態頁面（只送遊戲用的副檔名，一律帶 `Cache-Control: no-cache`，前端改版不必再加 `?v=`）、`/`、`/health`、`/demo` |
| `db.py` | MariaDB 連線設定（read/write 兩組帳密） |
| `auth.py` | 密碼雜湊（`hash_password`/`verify_password`）、token 產生，純函式 |
| `errors.py` | 共用的 `db_error()`（DB 例外轉成不洩漏細節的 500） |
| `converters.py` | 純轉換工具（型別正規化、時間格式） |
| `models.py` | 所有 Pydantic 回應/請求模型 |
| `queries.py` | 讀取用 SQL |
| `writes.py` | 寫入用 SQL（Unity 場次、登入 token） |
| `routers/sessions.py` | `POST /api/sessions`（Unity）、`POST /api/sessions/ticket`、`GET /api/games` |
| `score_ticket.py` | 成績開局票的簽發與驗證（HMAC，金鑰 `SCORE_TICKET_KEY`） |
| `routers/students.py` | `/api/students`、`/sessions`、`/report` |
| `routers/directory.py` | `/api/schools`、`/api/me/students`、`/api/teachers/{id}/students` |
| `routers/auth.py` | 登入／登出端點 |
| `routers/game_lock.py` | `/api/game-lock/acquire`、`heartbeat`、`release` |
| `routers/attention.py` | `/api/attention/me`（轉發手錶專心判定） |
| `routers/assets.py` | `/api/assets/me`（轉發學生素材清單） |
| `routers/rejected_scores.py` | `/api/sessions/rejections`（學生回報被退回的成績）、`/api/me/rejected-scores`（老師列出、標記已處理） |
| `routers/analysis.py` | `/api/analysis/{老師帳號}+統編/records`（外部分析平台整批匯出；通關碼驗證、存取紀錄） |
| `routers/identity.py` | 「每次 API 呼叫都驗身份」的 dependency（`Identity`/`get_current_identity`/`require_teacher`/授權檢查），獨立成模組是為了避免 `routers/auth.py` 和 `routers/students.py` 互相 import 造成循環匯入 |
| `seed.py` | 灌假成績到 `_test`（`--prod` 才碰正式庫），假學生密碼固定 `test1234` |
| `seed_directory.py` | 冪等灌注 `school`／`teacher`，順便幫還沒帳號的老師指派 `account`+密碼並印出 |
| `manage_passwords.py` | CLI，手動重設單一老師/學生的密碼（帳號缺的話順便補一個） |

### 3.2 五個 `game_type` 對應表

| Unity 送的 / API 回的 | DB 存的 | 細部表 | 有雙人版？ |
|---|---|---|---|
| `DAT` | `DAT` | `dat_result` | 有 |
| `DCCS` | `DCCS` | `dccs_result` | 有 |
| `EFT` | `EFT` | `eft_result` | 有 |
| `IM` | `IM` | `im_result` | 沒有 |
| `TGame` | `TGAME`（DB 全大寫） | `tgame_result` | 有 |

### 3.3 資料庫帳號

依最小權限拆分（見 [ADR-0001](adr/0001-least-privilege-db-accounts.md)）：`app_ro`（讀，正式庫）、
`game_writer`（整庫讀寫、不能改表結構，正式庫；成績、登入、遊戲鎖都走它）、`seeder`（讀寫加 `CREATE`、`ALTER`，只能 `_test`）、
`root`（全權，人工維運用）。權限表與 Railway 的設定見 `README.md`「資料庫帳號與權限」。

### 3.4 怎麼幫一個人設密碼／查帳號

```bash
# 批次：幫還沒帳號的老師指派帳號+密碼（印出一次，冪等，不覆蓋既有的）
uv run python seed_directory.py

# 單一：重設某位老師/學生的密碼（帳號缺的話順便補一個）
# 預設產生隨機密碼並印出一次；加 --ask 改成自己輸入（不顯示、問兩次、至少 8 個字）
uv run python manage_passwords.py teacher <school> <老師姓名>
uv run python manage_passwords.py student <school> <studentKey> --ask
```

帳號本身不會出現在任何 API 回應裡（避免順手洩漏登入憑證的一半），要查只能看 DB
的 `teacher.account` / `student.account` 欄位，或上面兩支腳本的輸出。唯一的例外是
`GET /api/attention/me` 的 `subject`：登入學生本人的帳號換成手錶代號（例如 `S001`），只回給本人。
