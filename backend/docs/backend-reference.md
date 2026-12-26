# 後端 API + 資料庫結構總覽

一站式參考文件：現在有哪些 API、每支要不要登入、資料庫長什麼樣子。給自己、前端、
Unity、廠商快速對照用。**精確定義以程式碼為準**——API 是 `routers/*.py`，
資料庫是 [`schema.sql`](../schema.sql)（正式庫靠 `migrations/` 跟上它，見 [`database-schema.md`](database-schema.md)「改資料表結構」）；
這份文件是兩者的濃縮整理，程式改了這份可能會晚一步更新。

每個主題只寫在一個地方，其他地方連過去：

- 端點清單（§1）與模組表（§3.1）：這份文件
- 前端要串接的 request／response 欄位（含完整 JSON 範例）：
  [`frontend-integration-guide.md`](frontend-integration-guide.md)
- 寫成績（`POST /api/sessions`、成績票、被退回成績的回報）：
  [`unity-integration-guide.md`](unity-integration-guide.md)
- 資料庫帳號與權限：[`README.md`「資料庫帳號與權限」](../README.md#資料庫帳號與權限)
- 詞彙（成績票、`received_at`、`assets_used` 等）：[`CONTEXT.md`](../CONTEXT.md)
- 資料庫的完整 ER 圖與歷次結構變更：[`database-schema.md`](database-schema.md)
- 帳密登入為什麼長這樣（決策脈絡）：
  [`docs/adr/0004-teacher-student-password-login.md`](../../docs/adr/0004-teacher-student-password-login.md)

---

## 1. API 端點總覽

每支一行，只寫做什麼、要什麼驗證。欄位寫在每組開頭標明的文件裡。

「驗證」欄的意思：

| 標示 | 意思 |
|---|---|
| 公開 | 不用帶 `Authorization`，誰都能打 |
| 老師 | 要帶 `Authorization: Bearer <token>`，且該 token 必須是老師登入拿到的；查別場域一律 `403` |
| 學生 | 要帶學生登入拿到的 token；只處理這位學生自己的資料 |
| 老師或學生 | 老師 token（限自己場域）或學生 token（限自己）都可以，403 規則同上 |
| 通關碼／金鑰 | 伺服器對伺服器，在請求標頭帶共用金鑰。環境變數沒設或少於 32 個字元時，端點回 `404`（`service_key.py`） |

### 1.1 系統（`main.py`）

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| GET | `/health` | 公開 | 存活檢查：讀取、寫入兩個資料庫帳號都連得上才回 `{"status":"ok"}`，連不上回 500。Railway 等它回 200 才把新版換上去，所以資料庫位址或帳密設錯的版本不會上線 |
| GET | `/` | 公開 | `307` 轉到登入頁 `/app/Home/index.html` |
| GET | `/docs`、`/redoc`、`/openapi.json` | 預設關閉 | 互動式文件。環境變數 `API_DOCS=1` 才開，正式站不設 |
| GET | `/app/<資料夾>/…` | 公開 | 網站頁面：首頁、選遊戲頁、老師平台、各款遊戲。只掛白名單裡的 9 個資料夾，見 §3.1 的 `main.py` |

頁面和 API 同源，後端不設 CORS；#198 拿掉的舊網址回 `404`，清單見 [`frontend-integration-guide.md`](frontend-integration-guide.md) §0.1。

### 1.2 帳密登入（`routers/auth.py`）

欄位：[`frontend-integration-guide.md`](frontend-integration-guide.md) §2.0（含 `/api/auth/me`、heartbeat）。

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| POST | `/api/auth/teacher/login` | 公開 | 老師用帳號＋密碼登入，回 `token` |
| POST | `/api/auth/student/login` | 公開 | 學生用帳號＋密碼登入，回 `token` |
| POST | `/api/auth/student/pair-login` | 公開 | 雙人登入：兩位都核對通過，才在同一個交易裡一起接手登入；任一位失敗，兩位都不動（[ADR-0005](../../docs/adr/0005-block-duplicate-login.md)） |
| POST | `/api/auth/logout` | 公開（帶 token 才有作用） | 登出當前 token；找不到 token 也回 `204` |
| GET | `/api/auth/me` | 老師或學生 | 由 token 查身分 |
| POST | `/api/auth/heartbeat` | 老師或學生 | 使用者仍在操作時延長登入：閒置 30 分鐘過期，最多到登入後 8 小時 |

帳號不存在，或帳號存在但 `password_hash` 是空的／NULL／格式錯誤／演算法不符／迭代次數不合法時，
後端都會改對一組假雜湊跑一次 PBKDF2 並回登入失敗，「帳號不存在」與「密碼錯誤」回應時間相同。

帳號最長 64 字、密碼最長 256 字，超過回 `422`。帳號只認 ASCII 英數字，含其他字元的一律當成帳號不存在：
資料庫比對帳號時不分大小寫也不分重音，不擋的話，換個長得像的寫法就能多猜一輪密碼。

失敗次數限制（`login_throttle.py`）：同一個帳號 15 分鐘內密碼錯 10 次，就暫停登入到最早那次失敗滿 15 分鐘
（回 `429`，`Retry-After` 標頭給秒數），期間密碼正確也一樣要等；登入成功會清掉紀錄。以身分＋帳號計數，
不看 IP；計數只放在記憶體，服務重啟就歸零。同一個帳號的登入一次只處理一個，同時送來的錯誤密碼繞不過次數限制。
老師登入和 `POST /api/service/asset-login` 共用同一份失敗紀錄。

登入不會拖住其他 API（`login_throttle.attempt`，#148）：已鎖定的帳號一進來就回 `429`，不排隊；同時處理中的登入
（含排隊等帳號鎖、等 PBKDF2 名額的）最多 16 個，超過的立刻回 `503`（`Retry-After: 3`），排隊合計超過 3 秒也回 `503`。
同時在算 PBKDF2 的最多 4 個，限制的是 CPU。端點都是同步的，共用 AnyIO 預設的 40 條工作執行緒，
登入最多占 16 條，其餘留給成績、heartbeat 等請求。要等外部服務的 `/api/assets/me`、`/api/attention/me` 各用自己的
16 條名額，素材服務或手錶平台卡住時不影響其他 API。`503` 沒有核對密碼，不算一次失敗。

同一個帳號同時登入兩次（含雙人登入與單人登入撞到同一位學生）時依序接手，兩邊都回 `200`，最後只留後到的那個登入，
先到的那個 token 下一次呼叫 API 就是 `401`，和隔幾秒登入兩次一樣（`writes._take_over` 先鎖住帳號那一列，#192）。

解除鎖定：學生被鎖時，同場域的老師可以在老師平台解除（§1.3 的 `unlock-login`）；老師帳號被鎖只能等，
或由維護者在 Railway 重啟後端服務（計數只在記憶體，重啟會清掉所有帳號的紀錄）。帳號是連號的，
知道格式的人每 15 分鐘送幾百個請求，就能把整份名單（所有學生和老師）一起鎖住；這是目前接受的取捨（#148），
遇到時照上面的方式解除。

`account` 是後端另外指派的**全域唯一**帳號（老師 `T001`、學生 `S001` 這種格式），
**不是**老師姓名或 `studentKey`——兩者都只在單一 `school` 內唯一，撐不住不選場域、
單靠帳號查到唯一一個人的登入表單。帳號由 `import_roster.py` 匯入名錄時產生，
`manage_passwords.py` 重設密碼時替還沒帳號的人補一個，見 §3.4。

### 1.3 老師看自己場域（`routers/directory.py`、`routers/rejected_scores.py`）

欄位：[`frontend-integration-guide.md`](frontend-integration-guide.md) §2.3；整個場域的成績見 §2.4，解除登入鎖定見 §2.8，被退回的成績見 §2.9。

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| GET | `/api/me/students` | 老師 | 老師所屬場域全部學生的概況，身分只取自 token，不接受任何參數 |
| GET | `/api/me/students/records` | 老師 | 所屬場域每位學生的場次明細（單人與雙人），一次回完；老師頁的場域總覽用。身分只取自 token，不接受任何參數 |
| POST | `/api/me/students/{studentKey}/unlock-login` | 老師 | 解除自己場域某位學生的登入鎖定；別的場域的學生回 `404`。每次解除都寫一筆 log（`auth.unlock`） |
| GET | `/api/me/rejected-scores` | 老師 | 自己場域還沒處理的被退回成績（#139），新到舊最多 200 筆。不回傳學生帳號（#178） |
| POST | `/api/me/rejected-scores/{id}/resolve` | 老師 | 標記一筆被退回的成績已處理，從清單拿掉；不存在或別的場域回 `404`，老師看到之後那一列換成較高的關卡回 `409`。每次標記寫一筆 log（`rejected_scores`） |

### 1.4 學生報表（`routers/students.py`）

欄位：[`frontend-integration-guide.md`](frontend-integration-guide.md) §2.6。

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| GET | `/api/students/{studentKey}/report` | 老師或學生 | 每一場的明細。老師頁、選遊戲頁、遊戲頁（開局時看有沒有只玩完前半場）用這支；外部分析平台整批匯出用 `/api/analysis/…` |

`studentKey` 格式是 `grade_caseId`（例 `G1_S03`），格式錯回 `400`。

### 1.5 已刪除的端點

`GET /api/schools`、`/api/schools/{school}/teachers`、`/api/teachers/{teacherId}/students`、`/api/students`、
`/api/students/{studentKey}/sessions`、`/api/games` 在 #198 刪掉了：2026-12 查 30 天的 Railway HTTP 紀錄，
只有測試工具在打，前端與分析平台都沒用。現在打這幾個網址回 `404`。
節號不重排，下面的 §1.6 以後不變。

### 1.6 成績寫入（`routers/sessions.py`、`routers/rejected_scores.py`）

欄位與錯誤碼：[`unity-integration-guide.md`](unity-integration-guide.md)（成績票見 §3.6，回報被退回的成績見 §3.7，錯誤見 §4）。

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| POST | `/api/sessions` | 學生（本人；雙人另帶 `X-Partner-Authorization`） | 寫入一場成績，成功回 `201`。要帶開局拿的成績票（[ADR-0008](../../docs/adr/0008-score-ticket.md)），沒有或不符回 `400`、不寫入。動物追擊令與漂浮泡泡另記這一局看到的素材圖（[`database-schema.md`](database-schema.md)「欄位」的 `assets_used`） |
| POST | `/api/sessions/ticket` | 學生 | 開一局時拿這一局的成績票，綁這位學生、遊戲與 `submissionId`，30 天內有效；雙人局帶 `X-Partner-Authorization`，搭檔一起簽進票裡。不寫資料庫 |
| POST | `/api/sessions/rejections` | 學生 | 那台電腦回報一筆被後端退回的成績（#139），存進 `rejected_score`，不存成績內容。身分只取 token |

### 1.7 遊戲鎖、手錶專心判定與學生素材

欄位：[`frontend-integration-guide.md`](frontend-integration-guide.md) §2.10（遊戲鎖，決策見 [ADR-0006](../../docs/adr/0006-game-lock.md)）、
§2.11（`/api/attention/me`）、§2.12（`/api/assets/me`）。

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| POST | `/api/game-lock/acquire` | 學生 | 取得某款遊戲的鎖；同帳號另一個分頁正在玩時拿不到（`routers/game_lock.py`） |
| POST | `/api/game-lock/heartbeat` | 學生 | 遊玩中定期延長鎖，成功回 `204` |
| POST | `/api/game-lock/release` | 學生 | 離開遊戲時釋放鎖，回 `204` |
| GET | `/api/attention/me` | 學生 | 轉發手錶服務的專心判定（`routers/attention.py`）。手錶受試者代號是學生的登入帳號（`S001`…），位址與金鑰來自 `WATCH_API_BASE`、`WATCH_API_KEY`。手錶服務連不上、拒絕金鑰或沒設定時仍回 `200`、`result` 0，並在伺服器日誌記一行 |
| GET | `/api/assets/me` | 學生 | 轉發素材服務的學生素材清單（`routers/assets.py`），動物追擊令與漂浮泡泡用。素材編號是學生的登入帳號，素材服務回的 `studentId` 不轉給前端；位址與金鑰來自 `ASSET_API_BASE`、`ASSET_API_KEY`，完整網址只收 `ASSET_API_BASE` 的主機（[`../README.md`](../README.md)「素材平台的連線」）。素材服務出錯、拒絕金鑰或沒設定時仍回 `200` 和空清單，`available` 是 `false` |

### 1.8 伺服器對伺服器

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| GET | `/api/analysis/{老師帳號}+02750963/records` | 通關碼（`X-Analysis-Key`，環境變數 `ANALYSIS_API_KEY`） | 給外部分析平台：老師所屬場域全部學生的全部遊玩紀錄（`routers/analysis.py`）。欄位見 [`analysis-export.md`](analysis-export.md) |
| POST | `/api/service/asset-login` | 金鑰（`X-Asset-Service-Key`，環境變數 `ASSET_SERVICE_KEY`） | 給素材平台的伺服器核對老師帳號密碼，不建立 WebGames 的登入（`routers/asset_service.py`，決策見 [ADR-0007](../../docs/adr/0007-asset-platform-teacher-login.md)）。欄位見 [`frontend-integration-guide.md`](frontend-integration-guide.md) §2.13 |

### 1.9 通用錯誤

狀態碼與錯誤 body 見 [`frontend-integration-guide.md`](frontend-integration-guide.md) §5；成績寫入的錯誤見 [`unity-integration-guide.md`](unity-integration-guide.md) §4。

---

## 2. 資料庫結構（MariaDB，12 張表）

每張表的欄位、型別與說明見 [`database-schema.md`](database-schema.md) 的「欄位」，ER 圖與外鍵也在那份。

---

## 3. 快速對照

### 3.1 模組 → 檔案

| 檔案 | 職責 |
|---|---|
| `main.py` | 建立 app、掛載所有 router；安全標頭（含 HSTS 與 `csp.py` 的 CSP；`API_DOCS=1` 的文件頁只帶 `frame-ancestors`）、採用 `X-Forwarded-Proto` 的協定；所有請求的本文最多 64 KiB，超過回 `413`（`RequestSizeLimitMiddleware`，見 §1.9）；啟動時檢查四個 DB 帳密變數與 `SCORE_TICKET_KEY`，缺了不啟動；`/`（轉到登入頁）、`/health`。依白名單把專案根目錄的 9 個資料夾掛在 `/app/<資料夾>/`（本機沒有的資料夾略過），只送 `.html`、`.js`、`.css`、`.png`、`.webp`、`.csv`、`.woff2` 與 `manifest.json`，其餘回 `404`；`/app/*` 帶 `Cache-Control: no-cache`，瀏覽器每次帶 ETag 問伺服器，沒變回 `304`；送出 HTML 時自動替樣式表與一般腳本的網址加上 `?v=內容雜湊前 8 位`（`versioned_html`；ES 模組不加，同一個檔案才不會變成兩個模組），帶對版號的請求回 `immutable`，原始檔不必手寫版號（#174）；ETag 依檔案內容算（`content_etag`），不用 Starlette 預設的修改時間：每次部署所有檔案的修改時間都會變，用它算的話每台裝置在每次部署後都要整份重抓；檔名帶內容雜湊的檔案（`名稱.8 個十六進位字.副檔名`，目前是 `shared/fonts/` 的字型與 `shared/posters/` 的海報）改回 `Cache-Control: public, max-age=31536000, immutable`，瀏覽器不必再問；`.woff2` 以 `font/woff2` 送出；`/api/*` 的回應（含錯誤）一律帶 `Cache-Control: no-store`，身分、成績與名單不留在瀏覽器快取。日誌格式只在這裡設定一次；任何 `pymysql.MySQLError` 都由這裡唯一的例外處理器記下完整錯誤、回不洩漏細節的 `500`（`資料庫查詢失敗`），router 不再各自包 `try/except`；例外是存成績的 `POST /api/sessions`，自己接住並回 `資料庫寫入失敗` |
| `csp.py`、`csp.json` | Content-Security-Policy：規則只寫在 `csp.json`，`csp.py` 把裡面的 `ASSET_API_BASE` 換成那個環境變數的來源（`scheme://主機[:port]`，沒設或格式不對就拿掉），組成標頭，並寫下每一條的理由。瀏覽器測試的假後端（`tests/support/csp.mjs`）讀同一份 `csp.json`（#236） |
| `db.py` | MariaDB 連線：`get_connection()` 用讀取帳號 `DB_USER`，`get_connection(write=True)` 用寫入帳號 `DB_WRITE_USER`，`get_admin_connection()` 用管理帳號 `DB_ADMIN_USER`（只給名錄與密碼腳本）。連線一律加密（不驗證憑證），所有連線共用一份 TLS 設定；資料庫要開著 TLS |
| `auth.py` | 密碼雜湊（`hash_password`/`verify_password`）、帳號格式（`S001`／`T001`）、隨機密碼與 token、token 的 SHA-256（`token_digest`），純函式 |
| `login_throttle.py` | 登入失敗次數限制（同帳號 15 分鐘內錯 10 次暫停登入）與同時登入上限（處理中 16 個、算 PBKDF2 的 4 個），計數只在記憶體，見 §1.2 |
| `score_ticket.py` | 成績票的簽發與驗證（HMAC-SHA256，金鑰 `SCORE_TICKET_KEY`，30 天有效）；金鑰沒設或少於 32 個字元時丟例外，後端不啟動 |
| `assets_used.py` | 檢查成績帶的 `data.assets`，轉成 `dat_result`／`eft_result` 的 `assets_used` JSON 字串；格式不對回 NULL，成績照收（#154） |
| `service_key.py` | 伺服器對伺服器的共用金鑰：讀環境變數（少於 32 個字元視同沒設）、固定時間比對、記下呼叫者。分析匯出與素材平台核對共用 |
| `games.py` | 遊戲清單 `GAMES`（§3.2 那張表在程式裡唯一的一份）與由它推出的常數，加上多個 router 共用的轉換與組裝：`game_type` 正規化、毫秒轉時間、`submissionId` 正規化、`parse_student_key`、學生成績與報表的 `build_*` |
| `converters.py` | 純轉換工具（`mode` 篩選值的正規化、`studentKey` 拆成年級與個案編號、數值、時間格式） |
| `models.py` | 所有 API 請求與回應的 Pydantic 模型；老師登入、學生登入與素材平台核對老師共用 `LoginRequest` |
| `deps.py` | 每次 API 請求驗身分的 FastAPI 依賴（`Identity`／`get_current_identity`／`require_teacher`／`require_student`／授權檢查），需要登入的 router 都從這裡取 |
| `login.py` | 核對帳號密碼：帳號查詢、密碼比對、失敗次數與同時登入的限制（見 §1.2）；`routers/auth.py` 的登入與 `routers/asset_service.py` 的核對共用 |
| `queries.py` | 讀取用 SQL，走讀取帳號 |
| `writes.py` | 寫入用 SQL，走寫入帳號：成績、登入 token、遊戲鎖、被退回成績的回報 |
| `routers/sessions.py` | `POST /api/sessions`、`POST /api/sessions/ticket` |
| `routers/students.py` | `/api/students/{studentKey}/report`（組裝函式在 `games.py`） |
| `routers/directory.py` | `/api/me/students`（含整個場域的成績、解除學生登入鎖定） |
| `routers/auth.py` | 登入、雙人登入、登出、`/api/auth/me`、heartbeat |
| `routers/game_lock.py` | `/api/game-lock/acquire`、`heartbeat`、`release` |
| `routers/attention.py` | `/api/attention/me`（轉發手錶專心判定） |
| `routers/assets.py` | `/api/assets/me`（轉發學生素材清單） |
| `routers/rejected_scores.py` | `/api/sessions/rejections`（學生回報被退回的成績）、`/api/me/rejected-scores`（老師列出、標記已處理） |
| `routers/analysis.py` | `/api/analysis/{老師帳號}+統編/records`（外部分析平台整批匯出；通關碼驗證、存取紀錄） |
| `routers/asset_service.py` | `/api/service/asset-login`（素材平台的伺服器核對老師帳號密碼；金鑰驗證、存取紀錄） |
| `seed.py` | 灌假成績到測試庫，資料庫名稱不以 `_test` 結尾就拒絕執行；假學生密碼固定 `test1234` |
| `import_roster.py` | 從 CSV 匯入場域、老師、學生，只新增；新帳號的密碼隨機產生，只印到標準輸出一次（見 README「名錄匯入」）。用管理帳號 |
| `manage_passwords.py` | CLI，手動重設單一老師/學生的密碼（帳號缺的話順便補一個），並登出該帳號現有的所有登入。用管理帳號 |
| `cli_db.py` | 命令列腳本共用：預設連 `TEST_DB_NAME`（須以 `_test` 結尾），允許 `--prod` 的腳本才連 `DB_NAME` |
| `railway_db_accounts.sh` | 在 Railway 建立或輪換 `app_ro`、`game_writer`（寫進 `webgames` 的四個 `DB_*` 變數）與 `roster_admin`（密碼寫進 `mariadb` 的變數）；`--admin` 只處理 `roster_admin`，`--grants-only` 只套用權限（見 README） |
| `db_grants.sql` | 讀取、寫入、管理三個帳號的權限（寫入帳號的 `UPDATE` 到欄位），`railway_db_accounts.sh` 與 `tests/conftest.py` 共用 |
| `schema.sql` | 資料庫結構的唯一定義（測試庫、CI、`seed.py` 照它建表） |
| `migrations/*.sql` | 正式庫的結構變更，可重複執行；`tests/test_migrations.py` 比對它和 `schema.sql`，改了 `schema.sql` 沒附遷移時 CI 失敗 |
| `schema_diff.py` | 唯讀：比對資料庫的 `information_schema` 和 `schema.sql`，印出差異 |

`routers/` 底下的檔案只放端點，彼此不互相 import；兩個以上 router 要用的東西放在上面的頂層模組。

### 3.2 五個 `game_type` 對應表

| 送成績的 / API 回的 | DB 存的 | 細部表 | 有雙人版？（只有網頁版；Unity 沒有雙人版） |
|---|---|---|---|
| `DAT` | `DAT` | `dat_result` | 有 |
| `DCCS` | `DCCS` | `dccs_result` | 有 |
| `EFT` | `EFT` | `eft_result` | 有 |
| `IM` | `IM` | `im_result` | 沒有 |
| `TGame` | `TGAME`（DB 全大寫） | `tgame_result` | 有 |

程式裡這張表只有一份：`games.py` 的 `GAMES`。`KNOWN_GAME_NAMES`、`DOUBLE_CAPABLE_GAMES`、`GAME_RESULT_TABLES` 等常數都由它推出。

### 3.3 資料庫帳號

帳號、權限與 Railway 上的設定只寫在
[`README.md`「資料庫帳號與權限」](../README.md#資料庫帳號與權限)（決策見 [ADR-0001](../../docs/adr/0001-least-privilege-db-accounts.md)）。

### 3.4 怎麼幫一個人設密碼／查帳號

```bash
# 批次：匯入名錄，新老師、新學生的帳號+密碼印出一次（只新增，已有的列略過）
uv run python import_roster.py teachers teachers.csv

# 單一：重設某位老師/學生的密碼（帳號缺的話順便補一個）
# 預設產生隨機密碼並印出一次；加 --ask 改成自己輸入（不顯示、問兩次、至少 8 個字）
uv run python manage_passwords.py teacher <school> <老師姓名>
uv run python manage_passwords.py student <school> <studentKey> --ask
```

`manage_passwords.py` 換密碼時，會一併登出該帳號所有現有的登入；重設當下剛好有人用舊密碼登入，那次登入也不會成立（回 `401`）。兩支腳本都用管理帳號 `DB_ADMIN_USER` 連線；
在 Railway 上怎麼執行見 [`README.md`「在 Railway 執行名錄與密碼腳本」](../README.md#在-railway-執行名錄與密碼腳本)。

帳號不出現在 API 回應裡（避免順手洩漏登入憑證的一半），要查只能看 DB 的
`teacher.account` / `student.account` 欄位，或上面兩支腳本的輸出。例外只有兩個：

- `GET /api/attention/me` 的 `subject`：登入學生本人的帳號換成手錶代號（例如 `S001`），只回給本人。
- `POST /api/service/asset-login`：伺服器對伺服器，只給持有金鑰（`ASSET_SERVICE_KEY`）的素材平台。
  回 `teacherAccount` 和該場域學生的 `account`，素材平台用學生帳號當素材資料夾名稱
  （[ADR-0007](../../docs/adr/0007-asset-platform-teacher-login.md)）。

`GET /api/me/rejected-scores` 原本每筆都帶學生帳號，#178 拿掉了，老師平台只用 `studentKey` 認學生。
另外，`GET /api/assets/me` 回的圖片網址由素材服務決定；素材服務用學生帳號當資料夾名稱，網址路徑裡可能看得到學生自己的帳號。
