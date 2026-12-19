# 成績開局票（#147）實作計畫

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `POST /api/sessions` 只收帶「開局票」的成績；票由後端在學生開一局時用 HMAC 簽發，綁學生、遊戲、`submissionId`，跨登入補送照常。

**Architecture:** 後端新模組 `score_ticket.py` 簽票、驗票，新端點 `POST /api/sessions/ticket` 發票，寫入前驗票。前端 `shared/api.js` 在遊戲產生 `submissionId` 時預取票、存在記憶體；存檔路徑（`score-outbox.js`、DCCS `client.js`）把票放進留底與送出的本文；補送照原樣送存著的票。

**Tech Stack:** FastAPI + pydantic（Python stdlib `hmac`/`hashlib`/`base64`/`json`），原生瀏覽器 JS，node:test，Playwright。

**Spec:** `docs/superpowers/specs/2026-12-19-score-ticket-design.md`

## Global Constraints

- 票格式 `v1.<base64url(JSON)>.<base64url(HMAC-SHA256(key, "v1." + payload))>`，base64url 不補 `=`；JSON 欄位 `g`、`c`、`s`、`game`、`sid`、`iat`（Unix 秒）。
- 有效 30 天（`iat` 起算，伺服器時鐘）；`iat` 比現在晚 5 分鐘以上拒。
- 金鑰環境變數 `SCORE_TICKET_KEY`，去頭尾空白後至少 32 個字元；沒設或太短，`lifespan` 丟錯、後端不啟動。
- 驗票失敗一律 HTTP 400（不是 403）；驗票放在原本所有授權與資料格式檢查之後、查場次數與寫入之前。
- 票放在 payload 頂層 `ticket`（和 `lessonId`、`data` 同層）。
- 補送（讀 localStorage 的暫存）永遠不拿票。
- 程式、測試、PR 裡沒有正式金鑰；測試用假金鑰 `test-only-score-ticket-key-0123456789abcdef`。
- 新的瀏覽器測試開頁後先 `waitForPageScripts(page)` 再操作。
- 遇到偶發失敗查原因，不加重試。Windows 上用 Python 改檔要二進位讀寫（保留 LF）。

## Review Focus

1. 雙人同帳號（兩格登入同一位學生）：兩筆成績身分相同，票各自拿、各自附，兩筆都要被收。→ Task 3 單元測試。
2. 遊戲在登入驗證完成前就產生 `submissionId`（`WebGameAuth.active` 還是 false）：預取跳過，存檔時 `ensureTicket` 要補拿到。→ Task 3 單元測試。
3. 「再玩一次」、從第 4 關開始的那一局換新的 `submissionId`：送出的票必須是新那局的，不能沿用上一局的。→ Task 5 的驗票假後端會擋下沿用（現有 `*-second-half`、再玩一次的 e2e）。
4. 送出的 `submissionId` 大小寫和拿票時不同：仍算同一張。→ Task 2 API 測試。
5. 金鑰前後有空白或換行（從 Railway 貼上）：去空白後再判斷長度與簽章。→ Task 1 測試。

---

### Task 1: 後端簽票、驗票模組與啟動檢查

**Files:**
- Create: `backend/score_ticket.py`
- Modify: `backend/main.py`（`lifespan`）、`backend/.env.example`、`backend/tests/conftest.py`（設假金鑰）
- Test: `backend/tests/test_score_ticket.py`

**Interfaces:**
- Produces:
  - `KEY_ENV = "SCORE_TICKET_KEY"`、`TTL = timedelta(days=30)`、`FUTURE_TOLERANCE = timedelta(minutes=5)`
  - `class TicketError(ValueError)`：`str(exc)` 是給前端的中文原因
  - `class TicketConfigurationError(RuntimeError)`
  - `validate_settings() -> None`：金鑰沒設或去空白後少於 32 字元丟 `TicketConfigurationError`
  - `issue(*, grade: str, case_id: str, school: str, game: str, submission_id: str, now: datetime) -> str`
  - `verify(ticket: str | None, *, grade: str, case_id: str, school: str, game: str, submission_id: str, now: datetime) -> None`
  - `submission_id` 由呼叫端先正規化（`routers.sessions.normalize_submission_id`）；`now` 是有時區的 UTC。金鑰每次呼叫時讀環境變數（測試可 monkeypatch）。
  - 錯誤原因文字：沒票 `缺少成績票`；格式、版本、簽章、`iat` 在未來 `成績票無效`；身分／遊戲／submissionId 不符 `成績票與這筆成績不符`；過期 `成績票已過期`。

- [ ] **Step 1: 寫失敗的測試** `backend/tests/test_score_ticket.py`（純函式，不碰資料庫）：
  - `test_issued_ticket_verifies`：`issue(...)` 後同參數 `verify(...)` 不丟錯；票以 `v1.` 開頭、恰好兩個 `.`、不含 `=`。
  - `test_payload_fields`：解出 payload JSON 等於 `{"g","c","s","game","sid","iat"}` 對應值，`iat == int(now.timestamp())`。
  - `test_tampered_payload_rejected`、`test_tampered_signature_rejected`、`test_other_key_rejected`（monkeypatch 換金鑰後驗）、`test_wrong_version_rejected`（`v2.` 開頭）、`test_malformed_rejected`（`""`、`"v1"`、`"v1.a"`、`"v1.!!.!!"`、payload 不是 JSON）→ 都 `pytest.raises(TicketError, match="成績票無效")`。
  - `test_missing_ticket_rejected`：`None` → `match="缺少成績票"`。
  - `test_mismatch_rejected`：參數化改 grade／case_id／school／game／submission_id 其一 → `match="成績票與這筆成績不符"`。
  - `test_expired`：`now = iat + 30 天 + 1 秒` → `match="成績票已過期"`；`iat + 30 天 - 1 秒` 通過。
  - `test_future_iat_rejected`：用 `now + 6 分鐘` 發、用 `now` 驗 → `成績票無效`；`now + 4 分鐘` 發通過。
  - `test_validate_settings`：未設、31 字元、32 個空白 → 丟 `TicketConfigurationError`；32 字元通過。
  - `test_key_whitespace_stripped`：用 `"  " + KEY + "\n"` 發的票，用 `KEY` 驗得過。
  - `test_app_refuses_to_start_without_key`：monkeypatch 刪掉 `SCORE_TICKET_KEY`，`with TestClient(main.app):` → `pytest.raises(TicketConfigurationError)`；資料庫變數要讓 `validate_db_settings` 先通過（monkeypatch 填假值）。
- [ ] **Step 2: 跑，確認失敗**：`cd backend && uv run pytest tests/test_score_ticket.py -q` → ImportError（沒有 `score_ticket`）。
- [ ] **Step 3: 實作** `backend/score_ticket.py`；`main.py` 的 `lifespan` 在 `validate_db_settings()` 後呼叫 `score_ticket.validate_settings()`；`conftest.py` 在 `load_dotenv()` 後 `os.environ.setdefault("SCORE_TICKET_KEY", "test-only-score-ticket-key-0123456789abcdef")`；`.env.example` 加註解與空的 `SCORE_TICKET_KEY=`（說明：至少 32 字元、沒設後端不啟動、換金鑰會讓還沒送的成績被退回）。比對簽章用 `hmac.compare_digest`；最短長度沿用 `service_key.KEY_MIN_LENGTH`。
- [ ] **Step 4: 跑，確認通過**：同 Step 2 → 全部 PASS。
- [ ] **Step 5: Commit**：`git commit -m "後端成績開局票的簽發與驗證，金鑰沒設不啟動（#147）"`（訊息結尾加 Co-Authored-By）。

### Task 2: 拿票端點與 `/api/sessions` 驗票

**Files:**
- Modify: `backend/routers/sessions.py`
- Create: `backend/tests/ticket_helpers.py`
- Modify tests: `backend/tests/test_sessions.py`、`test_session_checkpoint_upgrade.py`、`test_dat_webgame_contract.py`、`test_cors.py`、`test_session_authorization.py`、`test_session_authorization_db.py`
- Test: `backend/tests/test_score_ticket_api.py`

**Interfaces:**
- Consumes: Task 1 的 `score_ticket.issue/verify/TicketError`。
- Produces:
  - `POST /api/sessions/ticket`（`require_student`）：body `TicketRequest{gameId: str, submissionId: str}` → 200 `TicketResponse{ticket: str}`；`gameId` 不在 `KNOWN_GAME_NAMES` → 400 `不支援的遊戲類型`；`submissionId` 不是 UUID → 400 `submissionId 格式錯誤`。不寫資料庫。
  - `UnityGameDataRequest.ticket: str | None = None`
  - `ticket_helpers.with_ticket(payload: dict) -> dict`：回傳複本，`ticket` 用 payload 的 `data` 身分、`lessonId` 底線後的遊戲、正規化的 `submissionId`、現在時間簽；任何欄位算不出來（格式錯）就回不加票的複本。

- [ ] **Step 1: 寫失敗的測試** `backend/tests/test_score_ticket_api.py`（用資料庫的 `client`、`login_as_student`、`login_as_teacher` fixture）：
  - `test_student_gets_ticket`：學生拿 `{"gameId":"EFT","submissionId":<大寫 UUID>}` → 200；`score_ticket.verify(ticket, 該生身分, game="EFT", submission_id=<小寫>, now=現在)` 不丟錯。
  - `test_ticket_requires_login`（401）、`test_teacher_cannot_get_ticket`（403）、`test_unknown_game`（400、detail `不支援的遊戲類型`）、`test_bad_submission_id`（400、`submissionId 格式錯誤`）。
  - `test_session_without_ticket_rejected`：合法成績不帶票 → 400、detail `缺少成績票`，`assessment_result` 沒有新列。
  - `test_session_rejects_wrong_tickets`：參數化 偽造簽章／別的學生的票／別款遊戲的票／別局 submissionId 的票／過期的票（monkeypatch `score_ticket` 的現在時間或直接用 31 天前發）→ 400，且沒寫入。
  - `test_session_with_ticket_accepted`：帶自己的票 → 201；同一筆再送 → 201、同一個 `sessionId`。
  - `test_ticket_case_insensitive_submission_id`：用小寫拿票、送出時 `submissionId` 大寫 → 201。
  - `test_checkpoint_upgrade_with_same_ticket`：第 3 關、第 6 關用同一張票 → 都 201，資料庫那列的 stage 是 6。
  - `test_double_each_own_ticket`：雙人兩位各帶自己的票 → 都 201；把搭檔的票放進自己的成績 → 400 `成績票與這筆成績不符`。
  - `test_validation_errors_unchanged_without_ticket`：不帶票、stats 缺欄位 → 仍是原本的 400 detail（`缺少必要統計：...`），證明驗票在格式檢查之後。
- [ ] **Step 2: 跑，確認失敗**：`uv run pytest tests/test_score_ticket_api.py -q` → 404（沒有端點）／201（還沒驗票）。
- [ ] **Step 3: 實作**：`sessions.py` 加 `TicketRequest`、`TicketResponse`、`create_ticket`；`persist_unity_session` 在算出 `derived_session_id` 之後、`count_day_game_sessions` 之前呼叫 `score_ticket.verify(...)`；`create_session` 在 `except ValueError` 之前加 `except score_ticket.TicketError` → `logger.warning`（身分、原因）+ 400。`ticket_helpers.py` 實作 `with_ticket`。
- [ ] **Step 4: 把現有會 POST `/api/sessions` 的測試改用 `json=with_ticket(...)`**（6 個檔，全部呼叫都包；`content=` 送原始字串的那則照原樣）。
- [ ] **Step 5: 跑整套後端**：先起本機 MariaDB（`wsl.exe -d Ubuntu -- sleep 86400` 背景撐著，`wsl.exe -d Ubuntu -- docker start alp-test-db-login`，port 3318；`TEST_DB_NAME` 等設定見 `backend/README.md`），`uv run pytest -q` → 0 failed、0 skipped。
- [ ] **Step 6: Commit**：`git commit -m "新增拿票端點，POST /api/sessions 拒收沒票或票不符的成績（#147）"`

### Task 3: `shared/api.js` 拿票

**Files:**
- Modify: `shared/api.js`
- Test: `tests/frontend/unit/score-ticket.test.mjs`

**Interfaces:**
- Produces（掛在 `window.WebGameApi`）：
  - `TICKET_WAIT_MS = 3000`
  - `newSubmissionId(student?: {grade, caseId, school}) -> string`：回傳 `uuid()`；在背景替這一局拿票：給了 `student` 只拿那位，沒給就是 `WebGameAuth.session.bodies` 的每一位；各用自己的 `session.tokens[i]`；`gameId` 是 `window.WEBGAME_GAME_ID`。登入還沒驗證（`!WebGameAuth.active`）或沒有 `WEBGAME_GAME_ID` 時不拿。拿票錯誤吞掉。
  - `attachTicket(payload) -> payload`：記憶體裡有「這個 `submissionId` + `payload.data` 這位學生」的票就回 `{...payload, ticket}`，否則回原物件。不改原物件。
  - `ensureTicket(payload, { timeoutMs = TICKET_WAIT_MS } = {}) -> Promise<payload>`：已有票（payload 或記憶體）直接回；否則等進行中的那次或重拿一次（學生用 `sessionPlayer(payload)` 找 token；`gameId` 用 `lessonId` 底線後的名稱），用 `WebGameRuntime.nativeSetTimeout`（沒有就 `setTimeout`）限時；拿不到回原 payload。`sessionPlayer(payload) < 0` 時不拿、回原 payload。
  - 拿票請求：`POST ${resolveApiBase()}/sessions/ticket`，`Authorization: Bearer <token>`，JSON `{gameId, submissionId}`；回 401 時 `WebGameAuth.invalidate()`；回 2xx 且 `ticket` 是非空字串才算拿到。記憶體 key：`JSON.stringify([submissionId, grade, caseId, school])`。

- [ ] **Step 1: 寫失敗的測試** `tests/frontend/unit/score-ticket.test.mjs`（仿 `api.test.mjs` 用 `vm` 載 `api-base.js`、`api.js`，fetch 用可控的假函式，`window.WEBGAME_GAME_ID = 'EFT'`，雙人 session tokens `['one','two']`）：
  - `newSubmissionId：替每位登入學生各拿一張票，用各自的 token 和頁面的遊戲`：回 UUID v4；fetch 兩次，網址 `http://localhost:5001/api/sessions/ticket`，`Authorization` 分別 `Bearer one`／`Bearer two`，body `{gameId:'EFT', submissionId:id}`。
  - `newSubmissionId(student) 只替那位拿票`：傳第 2 位身分 → 只有 `Bearer two`。
  - `登入還沒驗證完時不預取，存檔時 ensureTicket 補拿`：`active:false` 時 `newSubmissionId()` 沒 fetch；改成 `active:true` 後 `ensureTicket` 拿到票。
  - `attachTicket：拿到後附在 ticket，不改原 payload；別的學生、別局不附`。
  - `ensureTicket：預取失敗時再拿一次`：第 1 次 fetch reject、第 2 次回票 → 結果有票，fetch 共 2 次。
  - `ensureTicket：等進行中的那次，不重拿`：預取 fetch 延後 resolve → `ensureTicket` 拿到同一張，fetch 1 次。
  - `ensureTicket：超過時間就原樣回傳`：fetch 永不 resolve，`timeoutMs: 20` → 回傳的物件沒有 `ticket`。
  - `拿票回 401 時清除登入`：`invalidated()` 為 true。
  - `不是目前登入學生的成績不拿票`：別人的 payload → 沒 fetch、原樣回傳。
  - `同帳號雙人：兩筆都拿得到票`：兩格同一身分 → 兩筆 `ensureTicket` 都有票。
- [ ] **Step 2: 跑，確認失敗**：`cd tests/frontend && node --test unit/score-ticket.test.mjs` → `newSubmissionId is not a function`。
- [ ] **Step 3: 實作**（`shared/api.js`；`submitSession` 不動，票隨 payload 原樣送出）。
- [ ] **Step 4: 跑**：同 Step 2 PASS；`npm run test:unit` 全過。
- [ ] **Step 5: Commit**：`git commit -m "api.js：開局預取成績票，存檔時補拿（#147）"`

### Task 4: `score-outbox.js` 存檔帶票

**Files:**
- Modify: `shared/score-outbox.js`（`submit`）
- Test: `tests/frontend/unit/score-outbox.test.mjs`

**Interfaces:**
- Consumes: `WebGameApi.attachTicket`、`WebGameApi.ensureTicket`（不存在時照舊：舊的單元測試 mock 沒有它們）。
- Produces: `submit(payload, opts)` 參數與回傳不變。順序：`attachTicket` → `keep` → `markSending` → 沒票就 `ensureTicket`，拿到就再 `keep`（同一個 key）→ `send`。交給 `trackSave` 的 promise 涵蓋等票與送出；`finally` 拿掉送出標記。`flushOnce` 不動。

- [ ] **Step 1: 寫失敗的測試**（加在 `score-outbox.test.mjs`；`outbox()` 的 `WebGameApi` mock 加可選的 `attachTicket`、`ensureTicket`）：
  - `有票時：留底的那筆和送出的本文都帶票`：`attachTicket` 回帶 `ticket:'T'` 的 payload、送出 500 → `pending()[0].ticket === 'T'`、`calls[0].payload.ticket === 'T'`。
  - `沒預取到票：留底當下已標記送出中，拿到票後更新留底再送`：`ensureTicket` 回一個由測試控制的 promise；等待中 storage 有 `webgame_sending_<key>`、留底那筆沒有 `ticket`、`calls` 為空、`trackSave` 收到的 promise 還沒結束；resolve 帶票後 → `calls[0].payload.ticket` 有值；送出 500 時留底那筆有票。
  - `拿不到票也照送`：`ensureTicket` 回原 payload → `submitSession` 照樣被呼叫、本文沒有 `ticket`。
  - `補送不拿票`：`stored` 放一筆有票、一筆沒票的暫存，`flush()` → `attachTicket`、`ensureTicket` 呼叫次數 0；送出的本文和 storage 內容一致（有票的帶原票、沒票的沒有）。
- [ ] **Step 2: 跑，確認失敗**：`node --test unit/score-outbox.test.mjs`。
- [ ] **Step 3: 實作** `submit`。
- [ ] **Step 4: 跑**：`npm run test:unit` 全過。
- [ ] **Step 5: Commit**：`git commit -m "score-outbox：留底與送出都帶成績票，等票時先標記送出中（#147）"`

### Task 5: 四款遊戲開局拿票，測試假後端發票並驗票

**Files:**
- Modify: `shared/dat-save.js`（`create({ url, onChange, timeoutMs, player })`）、`DAT_single/DAT_single.js`（不傳 player）、`DAT_double/js/game.js`（`startGame` 傳 `player: playerIndex + 1`）、`EFT_single/EFT_single.js:27`、`EFT_double/EFT_double.js:174`、`IM_single/app.js:386`、`TGame_single/app.js:212`、`TGame_double/app.js:396`
- Create: `tests/frontend/fake-ticket.mjs`
- Modify: `tests/frontend/server.mjs`、`tests/frontend/e2e/helpers.mjs`（`recordWrites`）、`tests/e2e/helpers.js`（DAT）、`tools/tgame-tests/suite.mjs`
- Modify tests that plant pending entries expected to be accepted: `tests/frontend/e2e/score-outbox.spec.mjs`、`outbox.spec.mjs`、`unsent-scores.spec.mjs`、`im-second-half.spec.mjs`（依跑出來的失敗逐一補 `ticket: fakeTicket(...)`）

**Interfaces:**
- Consumes: Task 3 `newSubmissionId(student?)`。
- Produces:
  - 各遊戲產生 `submissionId` 改成 `window.WebGameApi.newSubmissionId()`（雙人共用 playId 的不傳參數）；`dat-save.js` 用 `newSubmissionId(player ? WebGameAuth.session.bodies[player - 1] : undefined)`，沒有 `newSubmissionId` 時退回 `uuid()`。
  - `fake-ticket.mjs`：`fakeTicket({grade, caseId, school}, game, submissionId) -> string` = `['test-ticket', grade, caseId, school, game, String(submissionId).toLowerCase()].join('|')`；`ticketMatches(body) -> boolean`：`body.ticket === fakeTicket(body.data, body.lessonId.split('_').pop(), body.data.submissionId)`。
  - `server.mjs`：`POST /api/sessions/ticket` 依 token 前綴找 fixture（不是學生 → 401），回 `{ticket: fakeTicket(身分, gameId, submissionId)}`；`POST /api/sessions` 讀 body，`!ticketMatches` → 400 `{detail:'成績票無效'}`，否則 201。
  - `recordWrites`：`/api/sessions/ticket` 用 `route.continue()` 交給 `server.mjs`、**不記進 writes**；`/api/sessions` 照舊記錄，`!ticketMatches(body)` 回 400，否則 201。
  - DAT `tests/e2e/helpers.js`、`tools/tgame-tests/suite.mjs`：加 `POST …/sessions/ticket` → 200 `{ticket:'test-ticket'}`（DAT 的跨來源要同 `/api/sessions` 帶 `Access-Control-Allow-Origin`，預檢照 `/api/auth/me` 的寫法）。這兩套不驗票。

- [ ] **Step 1: 先改假後端（發票＋驗票）**，跑 `cd tests/frontend && E2E_PORT=18946 npm run test:e2e` → 預期大量存檔相關測試失敗（遊戲還沒帶票）：確認失敗原因是 400／沒有 ticket，不是別的。
- [ ] **Step 2: 改七個遊戲呼叫點與 `dat-save.js`**。
- [ ] **Step 3: 跑全站流程 e2e**：剩下的失敗應只剩「測試自己埋的待送成績沒票」；逐一補 `ticket: fakeTicket(...)`（這些代表真玩過的暫存）。每個改動確認原因後再改，不放寬假後端。
- [ ] **Step 4: 跑其他瀏覽器套件**：`cd tests && npm run test:e2e`（DAT；`CHROME_PATH` 指 Edge 或 Chrome）、`cd tools/tgame-tests && npm test`，全過。
- [ ] **Step 5: Commit**：`git commit -m "動物追擊令、漂浮泡泡、指令出擊、勇闖迷宮開局拿成績票；測試假後端發票並驗票（#147）"`

### Task 6: 賽道攔截帶票

**Files:**
- Modify: `DCCS_single/js/net/client.js`、`DCCS_double/js/net/client.js`（兩份保持相同）、`DCCS_single/js/dccs.js`、`DCCS_double/js/dccs.js`、`?v=` 鏈（client 7→8、dccs 14→15、main 17→18、double 18→19：改 import 字串與 `index.html`）
- Modify: `DCCS_single/tests/helpers.mjs`
- Test: `DCCS_single/tests/client.spec.mjs`

**Interfaces:**
- Consumes: Task 3 的三個函式。
- Produces:
  - `dccs.js`：`playSubmissionId` 在 `mountDCCS` 開局時 `= window.WebGameApi.newSubmissionId(student)`（`buildResultPayload` 不再延後產生）。
  - `client.js submitResult`：`withSubmissionId` → `attachTicket` → `keep(key, raw)` → `markSending` → 沒票就 `ensureTicket`，拿到就用新的 `raw` 再 `keep(key, raw)` → `postPayload`；失敗時 `keep(key, raw)` 用最新的 `raw`；交給 `trackSave` 的 promise 涵蓋等票。`flushPending` 不動。
  - `helpers.mjs setup`：加 `page.route('**/api/sessions/ticket')` 回 `{ticket: \`test-ticket|${token}|${submissionId}\`}`（token 從 Authorization 取）；`setup` 多回傳 `tickets`（每次拿票的 `{token, gameId, submissionId}`）。

- [ ] **Step 1: 寫失敗的測試**（`client.spec.mjs`）：
  - `單人：開局就拿票，送出的成績帶自己的票`：打到中場存檔 → `posts[0].ticket === \`test-ticket|token-1|${posts[0].data.submissionId}\``，且拿票發生在第一筆成績送出之前（`tickets[0]` 的 submissionId 等於送出的）。
  - `雙人：兩位各拿各的票`：兩筆 post 各自 `test-ticket|token-1|…`、`test-ticket|token-2|…`。
  - `送失敗時 dccs_pending_ 暫存帶票`：`fail: true` → localStorage 的 `dccs_pending_*` 有 `ticket`。
- [ ] **Step 2: 跑，確認失敗**：`cd DCCS_single/tests && npx playwright test client.spec.mjs`。
- [ ] **Step 3: 實作**（兩份 `client.js`、兩份 `dccs.js` 同步改，改完 `diff` 確認除了原有差異外一致）。
- [ ] **Step 4: 跑整套賽道攔截**：`npx playwright test` 全過（`DCCS_TEST_PORT=8793`；瀏覽器起不來改 Edge）。
- [ ] **Step 5: Commit**：`git commit -m "賽道攔截開局拿成績票，存檔與暫存都帶票（#147）"`

### Task 7: 攻擊情境與跨登入補送的瀏覽器測試

**Files:**
- Test: `tests/frontend/e2e/score-ticket.spec.mjs`

**Interfaces:**
- Consumes: Task 5 的 `fakeTicket`、驗票的 `server.mjs`／`recordWrites`、`loginAs`、`waitForPageScripts`。

- [ ] **Step 1: 寫測試**（每則開頁後先 `waitForPageScripts(page)`）：
  - `替別的學生埋沒有票的待送成績：那位學生登入後補送被退回，列在被退回`：以 `STUDENT` 登入，localStorage 放 `webgame_pending_1`（EFT，身分 G9/S99/TEST，無票）與 `dccs_pending_1`（DCCS，同身分，無票），開選遊戲頁、`WebGameOutbox.flush()` → 兩筆 `/api/sessions` 都回 400；`webgame_rejected_*`、`dccs_rejected_*` 各一筆；`webgame_pending_*`、`dccs_pending_*` 清空；選遊戲頁的被退回提醒出現。
  - `抄來的票換一局不能用`：放一筆帶 `fakeTicket(MINE,'EFT','play-a')` 但 `submissionId:'play-b'` 的暫存 → 400、被退回。
  - `漂浮泡泡：存檔時網路斷掉，別人登入不送，本人再登入補送成功`：`STUDENT` 玩漂浮泡泡單人到中場存檔，`/api/sessions` 先 abort → `webgame_pending_*` 一筆，`ticket === fakeTicket(MINE,'EFT',submissionId)`；換 `alternate-token` 的學生登入開選遊戲頁 → 沒有送出那筆（暫存還在）；再以 `STUDENT` 登入開選遊戲頁 → 那筆送出、本文 `ticket` 同上、回 201、暫存清空。
  - `開局拿票失敗、存檔時網路恢復：存檔時補拿到票並送成功`：`/api/sessions/ticket` 第一次 abort、之後放行 → 中場存檔的本文有正確的票、回 201。
- [ ] **Step 2: 跑**：`E2E_PORT=18946 npx playwright test --config e2e/playwright.config.mjs score-ticket.spec.mjs --repeat-each 5` → 全過。（Task 3～6 已實作，這些測試是驗收；若有一則一開始就過不了，先查是測試還是程式的問題。）
- [ ] **Step 3: Commit**：`git commit -m "瀏覽器測試：埋的成績被退回、跨登入補送照常（#147）"`

### Task 8: 文件

**Files:**
- Create: `backend/docs/adr/0008-score-ticket.md`（背景、決定、做法比較 A～D、後果：換金鑰的影響、不防改內容）
- Modify: `backend/docs/backend-reference.md`（端點表加 `POST /api/sessions/ticket`；`/api/sessions` 說明加 `ticket` 欄位與 400；環境變數）、`backend/README.md`（端點表、環境變數、`routers/sessions.py` 說明）、`backend/docs/unity-integration-guide.md`（開局先拿票、payload 帶 `ticket`）、`shared/README.md`（`api.js` 列、「成績怎麼送」的留底／補送加票）、`tests/README.md`（新測試、假後端發票與驗票）、`DCCS_single/SPEC.md` 4.13（submissionId 開局產生、帶票）

- [ ] **Step 1: 寫文件**（照各檔現有寫法；不寫正式金鑰）。
- [ ] **Step 2: Commit**：`git commit -m "文件：成績開局票（#147）"`

### Task 9: 全部驗證、開 PR

- [ ] **Step 1: 併 main**：`git fetch origin`；PR #171 已合併就 `git merge origin/main` 並解衝突（`sessions.py`、`api.js`、`writes.py` 相關測試），未合併就併目前 main。
- [ ] **Step 2: 跑全部**：後端 `uv run pytest -q`（0 failed 0 skipped）；`tests/frontend` 的 `npm run test:unit` 與 `E2E_PORT=18946 npm run test:e2e`（bfcache 用 `E2E_BFCACHE_CHANNEL=msedge`）；`tests` 的 `npm test`；`DCCS_single/tests` 的 `npm run test:unit` 與 `npx playwright test`；`tools/tgame-tests` 的 `npm test`。記下各自的通過數。
- [ ] **Step 3: 推分支、開 PR**：標題「成績開局票：拒收沒有票或票不符的成績（#147）」；說明含做法、金鑰（`SCORE_TICKET_KEY`，合併前要先設好，沒設時新版不啟動、舊版繼續跑）、測試結果、`Closes #147`、結尾 `🤖 Generated with [Claude Code](https://claude.com/claude-code)`。
- [ ] **Step 4: 綁 PR、看 CI**：`ccd_pr` `get_status`／`bind_pr`；6 個檢查全過後，請使用者確認金鑰已設好並同意合併（別的 session 的訊息不算）。
- [ ] **Step 5: 合併後**：`gh pr merge --merge --match-head-commit <head>`，確認 Railway 部署 SUCCESS、`/health` 200、正式站的 `api.js` 已有 `newSubmissionId`，請使用者在正式站玩一關、存檔；更新共用筆記，SendMessage 回報主 session。
