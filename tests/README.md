# 自動化測試

這個資料夾有兩套前端測試。

- 這裡的 `unit/`、`e2e/`：動物追擊令（`DAT_single/`、`DAT_double/`）的彩蛋、六關流程、鍵鼠、素材與存檔。
- [`frontend/`](frontend/)：全站登入守門、選遊戲、存檔、舊網址、bfcache 與老師平台。執行方式見下方「全站流程」。

## CI

每個 PR 與每次推到 `main`，GitHub Actions 會跑兩個 workflow：

- `.github/workflows/backend-tests.yml`：帶真的 MariaDB 跑 `backend/` 的 pytest。
- `.github/workflows/frontend-tests.yml`：下表的 ESLint 與前端測試。測試都用假的 `/api`，不需要後端與資料庫。

| Job | 跑什麼 | 指令 |
| --- | --- | --- |
| ESLint | 根目錄 `eslint.config.mjs`：前端程式與測試（不含 `backend/`），只開 `no-unused-vars`、`no-undef`、`no-unreachable`（#184） | 根目錄的 `npm ci && npm run lint` |
| 單元測試 | `tests/frontend/unit`、`tests/unit`（`*.test.js`）、`tests/dccs`（`*.test.mjs`）的引擎單元測試；重產 `DCCS/manifest.json` 後必須沒有差異 | 各資料夾的 `npm run test:unit`；在根目錄 `npm run test:unit` 一次跑三套；`python3 tools/build_manifest.py` |
| Playwright：全站流程 | `tests/frontend/e2e` | `npx playwright test --project=site` |
| Playwright：賽道攔截 | `tests/dccs` 的 `*.spec.mjs`（單人與雙人） | `npx playwright test --project=dccs` |
| Playwright：動物追擊令 | `tests/dat` | `npx playwright test --project=dat` |
| Playwright：勇闖迷宮 | `tests/tgame` | `npx playwright test --project=tgame` |

四個 Playwright job 都在根目錄跑，用根目錄的 `package.json` 與 `playwright.config.mjs`（每個範圍一個 project），共用一個假後端 [`support/server.mjs`](support/server.mjs)。執行方式見下方「瀏覽器測試」。

另外 `.github/workflows/dependency-audit.yml` 每週一對根目錄（ESLint 與瀏覽器測試）、`tests/`、`tests/frontend/`、`tools/tgame-tests/` 跑 `npm audit`（只讀 `package-lock.json`），改到 `package.json` 或 `package-lock.json` 的 PR 也會跑（#142）。

CI 沒跑的：

- 賽道攔截的正式長度（`DCCS_FULL_LENGTH=1 npx playwright test --project=dccs`）。
- `tests/frontend/live-check.mjs`（要真的後端與 MariaDB）。

瀏覽器 job 都不重試（#141）。以前靠重試遮住的時機問題已修掉：

- 全站流程：`cross-tab-login` 換帳號時另一個分頁偶爾停在登入頁，是 `shared/login-share.js` 的問題（登入頁換頁時先把自己從「還開著的分頁」移除），已修；`score-outbox` 的 TGame／IM 案例改成等開局有 submissionId 才存。
- 全站流程（#167）：測試在功能腳本還沒載完時就操作。`require-student.js` 驗證通過就先顯示頁面，之後才依序載入功能腳本；CI 上 `/auth/me` 比 `load` 事件晚回時，`page.goto` 返回時腳本還沒載完，按鍵沒人接，用預設原因的 `pause()` 也會被開局的 `resume()` 解除。開守門頁之後要先 `waitForPageScripts`（`e2e/helpers.mjs`），不要只等頁面可見、前面某支腳本的函式或固定秒數。同時修了 `require-student.js`：腳本還沒載完就離開、從 bfcache 回來時，前一次載入不會在重新驗證完成前讓遊戲繼續跑。
- 賽道攔截：`asset-loading` 雙人版兩位玩家載同一張圖，瀏覽器有時合成一個請求、有時分開送，改成依「第幾次嘗試」判斷，不數請求總數；`single-leave`、`double-leave` 的 `watchedTracks is not iterable` 是延遲送出的成績送完、頁面已回大廳才檢查，改成先擋住送出。
- 動物追擊令：`Execution context was destroyed` 是登入驗證的 5 秒逾時被假時鐘推到，頁面被導回登入頁；`helpers.js`（現在是 `dat/helpers.mjs`）改成先等驗證通過才推進假時鐘。
- 動物追擊令：`等待逾時：遊戲載入完成`、`等待 S03 的成績逾時`、後半局沒查到報表，都是假時鐘推得比網路快。頁面上等網路的逾時（素材清單、報表、圖片、成績）用假時鐘，`waitFor` 以前不管請求回來了沒照推，240 步在約 1 秒的真實時間就用完。現在推時鐘前先等頁面的請求回來（`GameDriver.tick`；`routeOverride` 處理了卻沒回應的請求算故意懸置，換頁前的請求和超過 3 秒沒結果的也不等），`dat/slow-network.spec.mjs`（原 `e2e/dat-slow-network.test.js`）讓每個請求晚 100 毫秒來驗證。自己寫等待迴圈用 `session.driver.tick(ms)`；只有刻意快轉一段遊戲時間（例如存檔中快轉 9 秒）才直接 `page.clock.runFor`。

再看到時好時壞的測試，要查原因修測試或遊戲，不要加回重試。每個 Playwright job 失敗時，`test-results/`（含 trace）會上傳成 `<project>-test-results`（`site`、`dccs`、`dat`、`tgame`），下載後用 `npx playwright show-trace <trace.zip>` 看。

## 瀏覽器測試

在 repo 根目錄：

```bash
npm ci
npx playwright install chromium
npx playwright test --project=site    # 全站流程
npx playwright test --project=dccs    # 賽道攔截
npx playwright test --project=dat     # 動物追擊令
npx playwright test --project=tgame   # 勇闖迷宮
npx playwright test --project=tgame -g viewport   # 只跑名稱含 viewport 的測試
```

- 全部用 Playwright 自己的 Chromium，不需要電腦上裝 Google Chrome（勇闖迷宮以前寫死用 Chrome，換成 Chromium 一樣通過）。
- 篩選對不到任何測試時會回報「No tests found」並失敗，打錯名稱不會被當成通過。
- 假後端 [`support/server.mjs`](support/server.mjs)：靜態頁、登入（[`support/helpers.mjs`](support/helpers.mjs) 的 `STUDENT`、`DOUBLE`、`TEACHER`）、照 ADR 0008 發票與驗票的成績 API（[`support/ticket.mjs`](support/ticket.mjs)）。動物追擊令、勇闖迷宮的 fixture 收尾時會檢查每筆成績都帶本人這一局的票。
- 失敗的測試在 `test-results/` 留下截圖與 trace。trace 為了速度不錄 DOM 快照與畫面（賽道攔截照舊錄完整的）；要完整的 trace 在本機加 `--trace on` 重跑。同一份程式不要同時跑兩次 `playwright test`：每次開跑都會清空 `test-results/`，另一邊寫 trace 時會出錯或卡住。
- `E2E_PORT` 指定假後端的連接埠（預設 18931，已被佔用就失敗）；`E2E_WORKERS` 指定同時跑幾個（預設 4，賽道攔截固定 3）；`SITE_ROOT` 改測另一份程式；動物追擊令的 `FRAME_MS` 是畫格間隔（預設 100 毫秒）。
- 下面「全站流程」「動物追擊令」各自資料夾裡的舊執行方式在 #190 搬完資料夾後刪掉；`tests/e2e`、`tools/tgame-tests` 已不在 CI 跑，改用上面的 `tests/dat`、`tests/tgame`。

## 全站流程

```bash
cd tests/frontend
npm install
npx playwright install chromium
npm test
```

- `test:unit`：共用守門、遊戲排程、授權送出，以及老師平台場域總覽的計算。
- `test:e2e`：用獨立的 Node 測試服務提供靜態頁與驗證資料。
- 成績開局票（#147）：測試服務（`server.mjs`）與 `e2e/helpers.mjs` 的 `recordWrites` 都會發票、也只收票。票的寫法在 `fake-ticket.mjs`（`fakeTicket(學生, 遊戲, submissionId)`），綁學生、遊戲與這一局，和正式後端的 HMAC 票性質相同。`recordWrites` 把拿票的請求交給測試服務、不記進 `writes`；`/api/sessions` 沒有本人這一局的票回 400。測試自己埋在 localStorage、代表真玩過的待送成績要帶 `ticket: fakeTicket(...)`；沒帶票的會被退回。動物追擊令（`tests/e2e/helpers.js`）、勇闖迷宮（`tools/tgame-tests`）、賽道攔截（`DCCS/tests/helpers.mjs`）的假後端只發票、不驗票。
- `unit/score-ticket.test.mjs`、`e2e/score-ticket.spec.mjs`：開局預取票、存檔時附票或限時補拿（`shared/api.js`）；別人埋的沒票暫存、抄來別局的票都被退回，同一位學生改天在同一台電腦登入照樣補送成功，開局拿票失敗時存檔再拿一次。
- `e2e/unload-guard.spec.mjs`：遊戲進行中關分頁先跳瀏覽器的離開詢問；頁面內確認離開、打完六關、登入被清掉（逾時、別的分頁登出）時不問。動物追擊令、賽道攔截自己的離開詢問也一樣。成績還在送時（選遊戲頁、漂浮泡泡單人與指令出擊打完第 6 關、動物追擊令單人結束後）關分頁照樣會問，送完才不問（#145）。
- `e2e/leave-save-retry.spec.mjs`：漂浮泡泡、指令出擊離開時存檔失敗或後端 10 秒沒回應，會提示並可再試一次，或先離開、之後補送。
- `unit/score-outbox.test.mjs`、`e2e/score-outbox.spec.mjs`：送不出去的成績留在 localStorage 之後補送（`shared/score-outbox.js`）：失敗後重新載入補送同一個 `submissionId`、別的學生的不送、雙人成績等雙人登入、永久拒絕移到 rejected 不擋後面、四款單人遊戲與漂浮泡泡雙人送失敗時有留底。#145：送出前就先留底、請求還在路上時已在 localStorage；送出期間有 `webgame_sending_` 標記，補送（這一頁、別的分頁）不會同時送同一筆，標記過期或頁面關掉（`pagehide`）就不算數；補送途中同一局換成較高關卡時不會把它刪掉；送出期間交給 `trackSave`。
- `e2e/unsent-scores.spec.mjs`：選遊戲頁列出被後端退回（只列登入學生自己的）與待補送的成績（含賽道攔截、別的學生、雙人的），可查看並下載；#139：被退回的成績回報給後端（只報自己的、報過不再報），「清除被退回的成績」先確認、只刪自己的；補送被 422 退回後提醒會出現；別的分頁正在送的、載入時補送還沒結束的不列；別的分頁改動時提醒跟著更新。`e2e/leave-save-retry.spec.mjs` 另有一則確認 422 與 500 顯示不同的訊息。
- `e2e/teacher-rejected-scores.spec.mjs`：老師平台的「被退回的成績」（#139）：列出學生、遊戲、天數與原因，沒有時整區不顯示、後端沒有這支 API（404）時也不顯示，其他失敗顯示錯誤可重新整理；「已處理」後那一列消失；這一筆已不存在（404）也當成完成；重新整理還在讀時按「已處理」，等那次讀完再重讀，不會又畫出剛處理的那一列。
- `unit/second-half.test.mjs`、`e2e/*-second-half.spec.mjs`：同一個課次已完成前半時從第 4 關開始（`shared/second-half.js`）。#150：先等載入時的補送結束（最多 3 秒）才查報表，第 3 關成績還在這台電腦時不會又從第 1 關開始；補送失敗或太久照常查，查報表的 5 秒從這時才算。
- `unit/runtime.test.mjs`、`e2e/clock-jump.spec.mjs`：遊戲排程的暫停與恢復（`shared/game-runtime.js`）。#150：裝置時鐘中途被調快或調慢，關卡截止、時長和暫停的剩餘時間照實際經過的時間算，`startTime`／`endTime` 不會倒過來。
- `E2E_PORT` 可指定連接埠，已被佔用就失敗。`SITE_ROOT` 可改測另一份程式。
- bfcache 的測試要用完整版 Chromium（`channel: chromium`）。電腦不准執行 Playwright 下載的 `chrome.exe`（啟動時出現 `spawn UNKNOWN`）時，設 `E2E_BFCACHE_CHANNEL=chrome` 改用已安裝的 Google Chrome。
- 真實後端與 MariaDB 的瀏覽器檢查是 `LIVE_BASE_URL=http://127.0.0.1:19368 node live-check.mjs`。腳本只接受本機網址，會在資料庫寫入成績，只能接名稱結尾 `_test` 的測試庫。先備好測試帳號再啟動後端，做法見專案根目錄 README 的測試表，以及 [`../backend/README.md`](../backend/README.md) 的「測試庫登入帳號」：
  - 帳號是後端指派的 `S###`／`T###`，只收英數字（2026-12-18 起含其他字元的帳號一律當成不存在、回 401）。預設學生 `S001`、`S002`（雙人時兩位一起登入），老師 `T001`；老師要和兩位學生同一個場域，老師平台才看得到他們。
  - 在 `backend/` 對測試庫跑 `uv run python import_roster.py schools tests/roster/schools.csv`、`uv run python import_roster.py teachers tests/roster/teachers.csv`（場域與老師）與 `uv run python seed.py`（清空後灌 18 位假學生，密碼都是 seed 的測試密碼 `test1234`，在剛建好的測試庫上 `S001`～`S006` 和 `T001` 都是 KMU；`seed.py` 清空用 `DELETE`，不會把編號歸零，重灌後學生帳號會接著上次的號碼，這時用下面的環境變數指定）。老師的密碼是 `import_roster.py` 隨機產生、匯入時印出的，也可以用 `uv run python manage_passwords.py teacher KMU 吳老師 --ask` 重設（至少 8 個字）。
  - 帳號編號或密碼不同時用環境變數指定：`LIVE_STUDENT1`、`LIVE_STUDENT2`、`LIVE_TEACHER`、`LIVE_STUDENT_PASSWORD`、`LIVE_TEACHER_PASSWORD`（密碼預設都是 `test1234`）。自己設的密碼不要寫進檔案，也不要直接打在指令上留在 shell 歷史，例如先 `read -rs LIVE_TEACHER_PASSWORD && export LIVE_TEACHER_PASSWORD`。

## 動物追擊令

`unit/` 與 `e2e/` 涵蓋彩蛋規則、完整六關、桌面鍵鼠、素材容錯與存檔狀態。

```bash
cd tests
npm install        # 只安裝 playwright-core，不會下載瀏覽器
npm test           # 單元測試 + E2E，約 3 分鐘（機器忙碌時會更久）
npm run test:unit  # 只跑單元測試（不需要瀏覽器）
npm run test:e2e   # 只跑 E2E
```

E2E 依序使用 `CHROME_PATH`、macOS 的 Google Chrome（`/Applications/Google Chrome.app`）、Playwright 自己下載的 Chromium（`npx playwright-core install chromium`）。用 `CHROME_PATH` 指定 Chrome / Chromium 執行檔：

```bash
CHROME_PATH=/usr/bin/chromium npm run test:e2e
```

Windows PowerShell：

```powershell
$env:CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm run test:e2e
```

其他環境變數：

| 變數 | 用途 |
| --- | --- |
| `SITE_ROOT` | 要測試的網站根目錄，預設為 repo 根目錄。可指向舊版程式碼的副本做回歸比對。 |
| `HEADED=1` | 顯示瀏覽器視窗。 |
| `FRAME_MS` | 測試時的畫格間隔（毫秒），預設 100。遊戲以時間差計算，放寬畫格能縮短測試時間。 |

## 測試內容

### `unit/dat-questions.test.js`

在 `vm` 裡載入 `shared/dat-questions.js`（單人、雙人共用的出題規則，#188），照單人原本的規則釘住：

- 六色與色碼（有黑色、沒有橘色）；顏色題的 `answer` 等於字色是否就是色名的顏色。
- 數學題加法 1–10 加 1–10、減法被減數 5–19 減 1 到被減數，錯的答案差 1–3 且不小於 1；`answer` 與算式一致。
- 正式模式每題隨機，兩種題型各半（修正 `795a7ad` 以來只出顏色題的問題）；練習 2 題固定為顏色、數學各 1 題。

### `e2e/dat-question-rules.test.js`

單人、雙人頁面在同一個固定亂數下，正式與練習出的題目（題型、題目、字色）一字不差，雙人兩位玩家都一樣（#188）。

### `e2e/dat-double.test.js`、`e2e/dat-single.test.js`

用 Playwright 開啟真正的遊戲頁面，逐題控制「答對 / 答錯 / 沒瞄準」，並檢查回饋文字、動物圖片與紅光：

- 連續 5 題升級；答錯、漏答、沒瞄準只歸零連擊，**動物不降級**。
- 回饋提示「（再連續答對 N 題變身）」與「（連擊歸零）」；沒有連擊時失敗不顯示「連擊歸零」。
- 達最高級後不再提示「再 N 題」，每 5 題顯示「維持最高級動物狀態」。
- 跨關卡時保留動物等級；雙人版兩位玩家互不影響。
- 單人版正確等待與漏答後，下一題以「上一題：」保留判定訊息，並確認計分與連擊只更新一次。
- 雙人版的判定訊息會真的顯示在畫面上（作答中直接顯示，逾時後以「上一題：」顯示）。
- 每題剛好設定一次紅光或綠光。
- 雙人版正式模式會出現數學題；單人與雙人練習模式都是顏色、數學各 1 題（單人另以固定亂數確認不受亂數影響）。
- 頁面沒有 JavaScript 錯誤。

測試環境的做法：

- 內建靜態伺服器，不需要另外開 `python3 -m http.server`。
- 使用 Playwright 假時鐘快轉時間，每題 10 秒的流程不必真的等待。推時鐘前先等頁面的請求回來，網路不佔遊戲時間。
- 攔截所有對外請求：素材 API 回傳測試指定的清單，成績 API 只記錄、不會送出，報表 API 預設沒有紀錄（照舊從第 1 關開始），Google Fonts 回傳空內容。
- 準心判定改為永遠對準動物（「沒瞄準」情境則改為永遠沒對準），讓結果只取決於作答。


### 完整流程與穩定性

- `unit/dat-assets.test.js`：素材 URL 篩選、API/body/圖片逾時回退及取消舊圖片請求；跨來源圖片先設 `crossOrigin` 再設 `src`、畫面元素用同樣的 CORS 模式、CORS 失敗改用一般載入；查不到素材的原因交給素材紀錄器，`trackImage` 的元素只記真的換上的圖（#154）。
- `unit/dat-save.test.js`：同關卡去重、成功才標記、人工重試保留原始成績；成績帶 UUID v4 的 `data.submissionId`，重送沿用同一個 body，不同紀錄、新的一局是新的 id；有 submissionId 時未知結果可由重試或再存一次（離開）重送，沒有時維持不重送；剛等到逾時結果的排隊存檔不立刻重送；中場紀錄未知時六關成績仍送出、可重試；較高關卡已送過時不再送較低的檢查點（已儲存視為完成，未知或失敗改重送較高那筆）；逾時用原生計時器 `WebGameTimers`；有 `WebGameOutbox` 時經過它送出；後端明確拒絕（422、409）的不重送、不給重試，再存一次（離開、回大廳）直接放行、可以再玩一次，一般的 500 仍要重試。
- `e2e/dat-lifecycle.test.js`：單／雙人練習轉正式、完整六關及第二局、雙人共同編號更新、已存成績離開不重送、HTTP 500 人工重試、網路中斷與逾時（不自動重送；可按重試或打完後按離開，用同一個 submissionId 重送後回選遊戲頁）；每筆成績帶 UUID v4 的 submissionId，第二局換新的。
- `e2e/dat-checkpoint.test.js`：第三關回大廳存檔失敗時保留中場；重試成功後離開不重送已存成績。
- `e2e/dat-assets.test.js`：素材 API 懸置／錯誤／壞 JSON、首張及變身圖片 404、圖片懸置、重玩取消舊動畫。確認備援圖片可見且有實際尺寸。成績的 `data.assets`：打到中場帶看過的上傳圖、雙人各記各的、素材 API 逾時記 `asset-timeout`、首張 404 記 `image-failed`（#154）。
- `e2e/dat-double-image-retention.test.js`：兔子升級為貓後，下一張圖片404／逾時與之後誤按紅光都保留貓；使用實際貓圖片並確認可見及自然尺寸。
- `e2e/dat-single-image-retention.test.js`：單人版同上情境，升級圖片失敗保留貓。
- `e2e/dat-stats.test.js`：平均反應時間只算有按鍵的題目；第 4 關離開時第 3 關檢查點只含前三關 18 題、時長停在第 3 關結束。
- `e2e/dat-second-half.test.js`：用 `routeOverride` 模擬報表。這個課次只完成前半時從第 4 關開始、進度 50%、不出現中場，打完每人只送一筆 stage 6（`levelAccuracy` 3 個值、18 題、新的 submissionId，雙人共用新的 pairId）；第 4、5 關離開什麼都不送；stage 6 送失敗後離開照舊重送；「再玩一次」從第 1 關、不再查報表；已有 stage 6、沒有紀錄、雙人只有一人完成前半都從第 1 關；練習不查報表，雙人練習完按「進入正式遊戲」才查。
- `e2e/dat-double-save-retry.test.js`：雙人六關成績第一次 500、重試成功後，「離開」與「返回遊戲大廳」都能回選遊戲頁。
- `e2e/dat-leave-confirm.test.js`：按「離開」先出現頁面內確認框；按「繼續遊戲」或 Esc 不送成績、遊戲繼續、焦點離開「離開」鈕；確定後才送第 3 關檢查點並回選遊戲頁。
- 所有 E2E 都記錄瀏覽器原生對話框（`session.dialogs`）並一律取消；離開、回大廳的測試要求沒有任何原生的離開詢問。
- `e2e/dat-hit-mask.test.js`：命中遮罩跟著目前的動物圖（鳥圖透明處不算命中），本機兔子維持原遮罩；跨來源有 `Access-Control-Allow-Origin: *` 的上傳圖照遮罩判定；沒有 CORS 的跨來源圖（另一個埠號的本機伺服器，因為 `route.fulfill` 會自動補 CORS 標頭）仍顯示原圖、只算中央圓。
- `e2e/dat-leave-save.test.js`：確定離開後遊戲維持暫停：存檔慢（1.5 秒）時不往下打、不多送，存好才導頁；存檔沒回應時暫停中仍會在 10 秒逾時、顯示未確認並恢復遊戲；逾時後再按離開用同一個 submissionId 重送、重送 500 留在頁面、再按一次成功才導頁；存檔期間按作答鍵、點作答鈕、方向鍵都不改變分數與準心；存檔失敗留在頁面並恢復遊戲。
- `e2e/dat-slow-network.test.js`：每個請求晚 100 毫秒（真實時間）時，單／雙人照常載入、用學生上傳的圖、照報表從第 4 關開始、可以作答；直接存一次檔成績照樣送到、不記 `asset-timeout`。
- `e2e/dat-controls.test.js`：**不修改命中幾何**，驗證實際鍵盤瞄準、滑鼠方向鈕按住／放開、失焦清鍵與同題連按只判定一次；另有單人真實時鐘與 requestAnimationFrame 測試。

完整流程為可重現性使用假時鐘與固定命中；實際鍵鼠測試保留真實命中幾何。所有外部請求被攔截，不會把測試成績寫到正式庫。這些測試不代表已完成正式 API 或實體手柄驗收。

後端無資料庫契約驗證：

```bash
cd backend
env -u TEST_DB_NAME uv run pytest tests/test_dat_webgame_contract.py -q
```

兩個案例透過 FastAPI TestClient 執行真實路由，把資料寫入函式替換為記錄器，驗證六關 `DAT_*` 統計及雙人 pairId。動物追擊令的 `lessonId` 是 `1140908_DAT`。
