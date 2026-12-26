# 自動化測試

前端的測試都在這個資料夾，共用根目錄的 `package.json`（ESLint 與 `@playwright/test`）和 `playwright.config.mjs`（每個範圍一個 project）。後端的 pytest 在 [`../backend/tests/`](../backend/tests/)，說明見 [`../backend/README.md`](../backend/README.md)。

| 資料夾 | 測什麼 | 指令（在根目錄） |
| --- | --- | --- |
| `unit/` | 共用程式（登入、成績送出與補送、遊戲排程、老師平台的計算）與動物追擊令的出題、素材。用 `node:test`，不開瀏覽器 | `npm run test:unit` |
| `site/` | 全站流程：登入守門、選遊戲、存檔、離開確認、bfcache、老師平台，以及漂浮泡泡、指令出擊 | `npx playwright test --project=site` |
| `dccs/` | 賽道攔截單人與雙人，另有引擎單元測試（`*.test.mjs`，`npm run test:unit` 一起跑）。說明見 [`dccs/README.md`](dccs/README.md) | `npx playwright test --project=dccs` |
| `dat/` | 動物追擊令 | `npx playwright test --project=dat` |
| `tgame/` | 勇闖迷宮 | `npx playwright test --project=tgame` |
| `support/` | 共用的假後端、成績票、登入資料與 helpers、網站根目錄與頁面清單、CSP | — |

## 執行

```bash
npm ci
npx playwright install chromium
npm run test:unit                    # 單元測試，不需要瀏覽器
npx playwright test --project=site   # 也可以換成 dccs、dat、tgame；不加 --project 就全部跑
npx playwright test --project=tgame -g viewport   # 只跑名稱含 viewport 的測試
```

- 全部用 Playwright 自己的 Chromium，不需要電腦上裝 Google Chrome。
- 篩選對不到任何測試時會回報「No tests found」並失敗，打錯名稱不會被當成通過。
- 失敗的測試在根目錄的 `test-results/` 留下截圖與 trace，用 `npx playwright show-trace <trace.zip>` 看。trace 為了速度不錄 DOM 快照與畫面（賽道攔截照舊錄完整的）；要完整的 trace 加 `--trace on` 重跑。
- 同一份程式不要同時跑兩次 `playwright test`：每次開跑都會清空 `test-results/`，另一邊寫 trace 時會出錯或卡住。

| 環境變數 | 用途 |
| --- | --- |
| `E2E_PORT` | 假後端的連接埠，預設 18931。已被佔用就失敗，不會連到別的伺服器。 |
| `E2E_WORKERS` | 同時跑幾個測試，預設 4（賽道攔截固定 3）。 |
| `SITE_ROOT` | 改測另一份程式（例如修正前的版本），確認測試抓得到錯誤。 |
| `E2E_BFCACHE_CHANNEL` | bfcache 的測試要完整版 Chromium（`channel: chromium`）。電腦不准執行 Playwright 下載的 `chrome.exe`（啟動時 `spawn UNKNOWN`）時設成 `chrome`，改用已安裝的 Google Chrome。 |
| `DCCS_FULL_LENGTH=1` | 賽道攔截用正式長度（每關 60 秒），見 [`dccs/README.md`](dccs/README.md)。 |
| `FRAME_MS` | 動物追擊令的畫格間隔（毫秒），預設 100。遊戲以時間差計算，放寬畫格能縮短測試時間。 |

## 假後端與共用 helpers

- [`support/server.mjs`](support/server.mjs) 是唯一的假後端，Playwright 開跑時自動啟動。它提供整個 repo 的靜態頁，回應登入驗證、照 ADR 0008 發成績票並驗票，其他 `/api` 回最少的內容。`/api/auth/me` 依 token 的第一段（`.` 之前）回身分：`student-token` 是 G9_S99、`student2-token` 是 G8_S88、`alternate-token` 是另一個場域的 G8_S77、`teacher-token` 是老師。測試用的 `/__test/revoke?token=…` 撤銷一個 token；`/__test/hold?token=…` 讓這個 token 的 `/api/auth/me` 先不回，等 `/__test/release?token=…` 才回（bfcache 的測試不能攔截請求，用它決定登入驗證何時完成）。
- **每個回應都帶正式站的 Content-Security-Policy**（#236）。[`support/csp.mjs`](support/csp.mjs) 讀後端的 [`../backend/csp.json`](../backend/csp.json)，和 `backend/csp.py` 用同樣的方式組成標頭，只有素材平台換成 `ASSET_ORIGIN`（`https://assets.test`），另加 `report-uri`：瀏覽器把每一筆違規回報送回假後端，假後端當場印出 `CSP 違規：…` 一行摘要，下一行是整份回報（`完整回報：{…}`，#252）。回報帶 `source-file` 時就是那支程式那一行送的；頁面自己的 `.js` 檔送的請求一定帶 `source-file`（連計時器、事件裡呼叫的也是）。沒有 `source-file`、只有 `line-number` 的，是沒有檔名的程式送的，例如測試用 `page.evaluate` 在頁面裡執行的程式。整輪測試結束時 [`support/csp-teardown.mjs`](support/csp-teardown.mjs)（`globalTeardown`）只要收到一筆就讓這輪失敗，列出哪一頁、哪一條、擋了什麼，即使每個測試本身都通過。不論測試怎麼開頁面（自己的 browser context、bfcache 用的另一個瀏覽器）都算進去，不必在測試裡掛監聽。[`site/csp.spec.mjs`](site/csp.spec.mjs) 另外逐頁檢查 17 個頁面，並確認規則真的擋得下行內 script、別的網站的圖與 fetch。
- [`support/helpers.mjs`](support/helpers.mjs) 是所有範圍共用的 helpers：
  - 登入資料 `STUDENT`、`DOUBLE`、`TEACHER`（`sessionStorage` 的 `webgame_identity`），兩位學生的編號與課次在 `PLAYER1`、`PLAYER2`。
  - `loginAs` 先開 Home 再寫入登入身分，每個 token 加上這次的亂數，登出只撤銷這一個；`storeSession` 在頁面腳本執行前寫入，要先裝假時鐘或一載入就要控制頁面時用它。
  - 報表用 `mockReport`、前半紀錄用 `firstHalfRecord`，頁面內的離開確認框用 `leaveDialog`。
- 成績開局票（#147）：票的寫法在 [`support/ticket.mjs`](support/ticket.mjs)（`fakeTicket(學生, 遊戲, submissionId)`），綁學生、遊戲與這一局，和正式後端的 HMAC 票性質相同。假後端與 `recordWrites` 都只收本人這一局的票，賽道攔截、動物追擊令、勇闖迷宮在測試結束時檢查攔到的每筆成績都帶票（`checkTicket`）。測試自己埋在 localStorage、代表真玩過的待送成績要帶 `ticket: fakeTicket(...)`，沒帶的會被退回。

## 寫測試時會踩到的事

- **開守門頁之後先 `waitForPageScripts`**（#167）。`require-student.js` 驗證通過就先顯示頁面，之後才依序載入功能腳本。CI 上 `/auth/me` 比 `load` 事件晚回時，`page.goto` 返回時腳本還沒載完：按鍵沒人接，用預設原因的 `pause()` 也會被開局的 `resume()` 解除。不要只等頁面可見、某支腳本的函式出現或固定秒數。它靠 `loginAs` 掛上的 init script 判斷；走真的登入表單、不用 `loginAs` 的測試，開頁面前先對 context 呼叫 `trackPageScripts`（例如 `site/cross-tab-login.spec.mjs`）。
- **功能腳本在登入驗證期間就會開始下載，但不執行**。要確認沒登入、登入失效時頁面沒啟動，檢查的是「有沒有執行」（`site/authorization.spec.mjs` 看 `<script>` 的 `load` 事件），不是「有沒有下載」；沒有登入時才會一支都不下載（`site/script-preload.spec.mjs`）。
- **瀏覽器的離開詢問開著時遊戲會暫停**，關掉後由一個計時器恢復。測試用 `unloadBlocked` 問過之後要馬上按鍵的話，它已經等到恢復才返回；自己派發 `beforeunload` 的要自己等。
- **Playwright 後註冊的 route 先處理**。`route.continue()` 直接送到網路（假後端），不會再交給先註冊的 route；要交給先註冊的用 `route.fallback()`。所以 `mockReport` 要在用 `continue()` 的攔截（例如 `recordWrites`）之後呼叫。
- **攔截請求會讓 Chrome 停用 bfcache**，bfcache 的測試不能用 `recordWrites` 這類攔截所有請求的 helper。
- **score-outbox 把 4xx 當成永久退回**（401、403、408、429 除外）。要模擬「後端暫時不通」用 `route.abort()` 或 5xx，不要回 4xx。
- **動物追擊令的假時鐘不能推得比網路快**。頁面上等網路的逾時（素材清單、報表、圖片、成績）也走假時鐘。`GameDriver.tick` 推時鐘前先等頁面的請求回來：`routeOverride` 處理了卻沒回應的算故意懸置，換頁前的請求和超過 3 秒沒結果的也不等。自己寫等待迴圈用 `session.driver.tick(ms)`，只有刻意快轉一段遊戲時間才直接 `page.clock.runFor`。`dat/slow-network.spec.mjs` 讓每個請求晚 100 毫秒來驗證這件事。
- **動物追擊令的完整流程用固定命中**（準心永遠對準，「沒瞄準」情境永遠沒對準），結果只取決於作答；`controls.spec.mjs` 的鍵鼠測試保留真實的命中幾何。瀏覽器原生的對話框都記在 `session.dialogs` 並取消，離開、回大廳的測試要求沒有任何原生的離開詢問。`hit-mask.spec.mjs` 測素材平台沒給 CORS 許可的圖時，回一個別的來源的 `access-control-allow-origin`：`route.fulfill` 遇到沒有這個標頭（名稱要小寫）的跨來源請求會自動補上許可。
- **頁面只能載入 CSP 准的來源**：本站、`data:` 的圖，以及素材平台 `ASSET_ORIGIN`（從 `support/csp.mjs` import，不要另寫網址）。測試要假造學生素材時放在 `ASSET_ORIGIN` 底下；換成其他來源（例如另開一個 `startFakeBackend()` 的連接埠）會被擋下，整輪失敗。用 `page.route` 自己 `fulfill` 的測試畫面（例如 `site/eft-harness.mjs`）沒有 CSP 標頭，不受這個限制。
- **`page.waitForFunction` 要給函式，不要給字串**：字串在條件還不成立、要重試時每次都用 `eval` 執行，被 CSP 的 `script-src 'self'` 擋下（第一次檢查不受頁面 CSP 限制，所以條件一開始就成立時看不出來，機器慢時才失敗）。頁面自己的頂層變數用 `/* global */` 列出後直接在函式裡讀。`page.evaluate` 只執行一次，給字串沒關係。
- **時好時壞的測試要查原因**，修測試或遊戲，不要加回重試（#141）。

## CI

每個 PR 與每次推到 `main`，GitHub Actions 跑 `.github/workflows/backend-tests.yml`（帶真的 MariaDB 跑 `backend/` 的 pytest）與 `.github/workflows/frontend-tests.yml`：

| Job | 跑什麼 |
| --- | --- |
| ESLint | 根目錄的 `eslint.config.mjs`：前端程式與測試（不含 `backend/`），只開 `no-unused-vars`、`no-undef`、`no-unreachable`（#184）。 |
| 單元測試 | `npm run test:unit`；另外重產 `DCCS/manifest.json`，必須沒有差異（#185）。 |
| Playwright：全站流程（1/2）、（2/2） | `--project=site`，用 `--shard` 拆成兩半 |
| Playwright：賽道攔截（1/2）、（2/2） | `--project=dccs`，用 `--shard` 拆成兩半 |
| Playwright：動物追擊令 | `--project=dat` |
| Playwright：勇闖迷宮 | `--project=tgame` |

六個 Playwright job 同時跑，都不重試。失敗時 `test-results/`（含 trace）上傳成 `<範圍>-test-results`（拆成兩半的是 `site-1`、`site-2` 等）。「Playwright：全站流程」「Playwright：賽道攔截」兩個 job 只彙總結果（Playwright 全部通過才通過），名稱留給分支保護的必要檢查。job 名稱不帶路徑：分支保護的必要檢查照名稱比對，搬資料夾時才不必跟著改。

`.github/workflows/dependency-audit.yml` 每週一對根目錄的 `package-lock.json` 跑 `npm audit`，改到 `package.json` 或 `package-lock.json` 的 PR 也會跑（#142）。

CI 沒跑的：

- 賽道攔截的正式長度（`DCCS_FULL_LENGTH=1`）。
- 真實後端與 MariaDB 的檢查（下一節）。

## 真實後端與 MariaDB 的檢查

```bash
LIVE_BASE_URL=http://127.0.0.1:19368 node tests/site/live-check.mjs
```

腳本只接受本機網址，會在資料庫寫入成績，只能接名稱結尾 `_test` 的測試庫。先備好測試帳號再啟動後端，做法見專案根目錄 README 的測試表，以及 [`../backend/README.md`](../backend/README.md) 的「測試庫登入帳號」：

- 帳號是後端指派的 `S###`／`T###`，只收英數字（2026-12-18 起含其他字元的帳號一律當成不存在、回 401）。預設學生 `S001`、`S002`（雙人時兩位一起登入），老師 `T001`；老師要和兩位學生同一個場域，老師平台才看得到他們。
- 在 `backend/` 對測試庫跑 `uv run python import_roster.py schools tests/roster/schools.csv`、`uv run python import_roster.py teachers tests/roster/teachers.csv`（場域與老師）與 `uv run python seed.py`（清空後灌 18 位假學生，密碼都是 seed 的測試密碼 `test1234`，在剛建好的測試庫上 `S001`～`S006` 和 `T001` 都是 KMU；`seed.py` 清空用 `DELETE`，不會把編號歸零，重灌後學生帳號會接著上次的號碼，這時用下面的環境變數指定）。老師的密碼是 `import_roster.py` 隨機產生、匯入時印出的，也可以用 `uv run python manage_passwords.py teacher KMU 吳老師 --ask` 重設（至少 8 個字）。
- 帳號編號或密碼不同時用環境變數指定：`LIVE_STUDENT1`、`LIVE_STUDENT2`、`LIVE_TEACHER`、`LIVE_STUDENT_PASSWORD`、`LIVE_TEACHER_PASSWORD`（密碼預設都是 `test1234`）。自己設的密碼不要寫進檔案，也不要直接打在指令上留在 shell 歷史，例如先 `read -rs LIVE_TEACHER_PASSWORD && export LIVE_TEACHER_PASSWORD`。

動物追擊令另有後端的無資料庫契約驗證：

```bash
cd backend
env -u TEST_DB_NAME uv run pytest tests/test_dat_webgame_contract.py -q
```

兩個案例透過 FastAPI TestClient 執行真實路由，把資料寫入函式替換為記錄器，驗證六關 `DAT_*` 統計，以及雙人兩位共用 submissionId 時後端推導出同一個 pair_id。動物追擊令的 `lessonId` 是 `1140908_DAT`。
