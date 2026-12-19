# 每局記下用了哪些素材圖（#154）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** DAT、EFT 每一局把學生實際看到的圖（素材檔名或內建）與改用內建的原因，隨成績存進 `dat_result.assets_used`／`eft_result.assets_used`。

**Architecture:** 後端 `/api/assets/me` 多回 `available`，前端才分得出「沒上傳」和「素材服務出錯」。前端用一個共用的記錄器（`shared/assets-used.js`）在圖真的顯示時記下檔名，存檔時把快照放進成績的 `data.assets`。後端驗證後轉成 JSON 字串寫入新欄位；格式不對存 NULL，成績照收。

**Tech Stack:** FastAPI + pydantic + pymysql（MariaDB 13.0.2）、原生 JS（classic script 與 ES module 並存）、pytest、node:test、Playwright。

**Spec:** `docs/superpowers/specs/2026-12-19-assets-used-design.md`

## Global Constraints

- `assets` 缺少或格式不對**絕不可**讓 `POST /api/sessions` 回 4xx；存 NULL，記一行 warning（不含學生身分以外的內容）。
- 欄位：`assets_used text DEFAULT NULL`，只加在 `dat_result`、`eft_result`。
- 存的 JSON：`{"shown":[...],"fallback":null|"asset-timeout"|"asset-unavailable"|"image-failed"}`，`failed` 只在非空時出現；`ensure_ascii=False`、`separators=(",", ":")`。
- `shown`／`failed` 各最多 50 個；每個檔名去空白後非空、最多 255 字。
- 上傳的圖記網址路徑最後一段（`decodeURIComponent`，解碼失敗保留原字串）；內建記 `builtin:` 加最後一段。判斷規則：`new URL(src)`（不給 base）解析成功且是 http／https 就是上傳的圖，否則是內建。
- `fallback` 優先序：素材清單層級（`asset-timeout`／`asset-unavailable`）＞`image-failed`（有 `failed` 時）＞`null`。老師沒上傳是 `null`。
- 前端改到的 classic script 在 HTML 的 `?v=` 要加一（`dat-assets.js?v=4` → `v=5`）。
- 文件與 commit 訊息用中文，commit 結尾加 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`，PR 用 `Refs #154`／`Closes #154`。

## Review Focus

1. 暫存中的舊成績（沒有 `assets`）補送 → 201，`assets_used` 是 NULL。（Task 2 測試）
2. `assets` 是字串、51 個檔名、300 字檔名、未知的 `fallback` → 201，存 NULL。（Task 2 測試）
3. 第 3 關有 `assets`、第 6 關沒帶（舊前端）→ 保留第 3 關的值（`COALESCE`）。（Task 2 DB 測試）
4. `/api/assets/me` 回 500 或不是 JSON → `fallback` 是 `asset-unavailable`，遊戲照樣用內建圖片開始。（Task 3 單元測試）
5. 檔名是百分比編碼的中文（`%E8%B2%93.png` → `貓.png`）或編碼壞掉（`%E8.png`）→ 不丟例外。（Task 3 單元測試）

---

### Task 1: `/api/assets/me` 回報有沒有查成功

**Files:**
- Modify: `backend/models.py`（`StudentAssetsResponse`）
- Modify: `backend/routers/assets.py`（`_response`、`my_assets`）
- Modify: `backend/docs/backend-reference.md`（`/api/assets/me` 的回應）
- Test: `backend/tests/test_assets.py`

**Interfaces:**
- Produces: `GET /api/assets/me` → `{"available": bool, "DAT": {"assets": {"files": [...]}}, "EFT": {...}}`。素材服務有回應（含空清單）→ `true`；沒設定 `ASSET_API_BASE`、HTTP 錯誤、連線失敗或逾時、學生沒有登入帳號 → `false`。

- [ ] **Step 1: 寫失敗的測試**：在 `test_assets.py` 既有的成功／失敗案例各補一個斷言：成功（含素材服務回空清單）`response.json()["available"] is True`；未設定、HTTPError、URLError／TimeoutError、帳號空白 `available is False`，且 `DAT`／`EFT` 的 `files` 仍是 `[]`。
- [ ] **Step 2: 跑測試確認失敗**：`cd backend && .venv/Scripts/python -m pytest tests/test_assets.py -q`（這台機器沒有 uv；CI 用 uv），預期 KeyError／斷言失敗。
- [ ] **Step 3: 實作**：`StudentAssetsResponse` 加 `available: bool = True`（註解寫 #154 用途）；`_response(body=None, available=True)`，失敗與沒帳號的路徑傳 `available=False`。
- [ ] **Step 4: 跑測試確認通過**：同上指令，全部 PASS；再跑 `.venv/Scripts/python -m pytest tests/test_api_docs.py -q`。
- [ ] **Step 5: Commit**：`後端：素材清單回報這次有沒有查成功（#154）`

### Task 2: 成績的 `assets` 驗證後寫入 `assets_used`

**Files:**
- Create: `backend/assets_used.py`
- Modify: `backend/routers/sessions.py`（`UnityGamePayload`、`persist_unity_session`）
- Modify: `backend/queries.py`（新增 `RESULT_EXTRA_COLUMNS`）
- Modify: `backend/writes.py`（`insert_session_with_stats`、`upgrade_session_stats`）
- Modify: `backend/tests/schema.sql`（兩張表加欄位）
- Modify: `backend/docs/database-schema.md`（新增「2026-12-19：`assets_used`（#154）」一節，含 ALTER 與上線順序）
- Test: `backend/tests/test_assets_used.py`（新）、`backend/tests/test_session_checkpoint_upgrade.py`

**Interfaces:**
- Produces: `assets_used.normalize_assets_used(game_name: str, raw: Any) -> str | None`；`ASSETS_USED_GAMES = frozenset({"DAT", "EFT"})`。
- Produces: `UnityGamePayload.assets: Any = None`。DAT／EFT 的 `stats` dict 一律帶 `"assets_used"` 鍵（值可為 None）；其他遊戲不帶。
- Produces: `queries.RESULT_EXTRA_COLUMNS = {"dat_result": ("assets_used",), "eft_result": ("assets_used",)}`。

- [ ] **Step 1: 寫失敗的單元測試** `test_assets_used.py`：
  ```python
  def test_valid_dat_assets_become_compact_json():
      raw = {"shown": ["貓.png", "builtin:dog.png"], "fallback": None}
      assert normalize_assets_used("DAT", raw) == '{"shown":["貓.png","builtin:dog.png"],"fallback":null}'

  def test_failed_list_is_kept_only_when_not_empty():
      raw = {"shown": ["builtin:箭頭00.png"], "fallback": "image-failed", "failed": ["a.png"]}
      assert json.loads(normalize_assets_used("EFT", raw))["failed"] == ["a.png"]
      assert "failed" not in json.loads(normalize_assets_used("EFT", {"shown": [], "fallback": None, "failed": []}))

  @pytest.mark.parametrize("raw", [
      "not-a-dict", {"fallback": None}, {"shown": "a.png", "fallback": None},
      {"shown": ["a.png"] * 51, "fallback": None}, {"shown": ["x" * 256], "fallback": None},
      {"shown": ["  "], "fallback": None}, {"shown": [], "fallback": "boom"},
      {"shown": [], "fallback": None, "failed": "a.png"},
  ])
  def test_invalid_assets_are_dropped(raw, caplog):
      assert normalize_assets_used("DAT", raw) is None
      assert "assets" in caplog.text

  def test_missing_assets_and_other_games_give_none():
      assert normalize_assets_used("DAT", None) is None
      assert normalize_assets_used("DCCS", {"shown": ["a.png"], "fallback": None}) is None
  ```
  路由層（同檔，用 `test_session_checkpoint_upgrade.py` 的 `api` fixture 模式替身 `writes.insert_session_with_stats`）：DAT 帶合法 `assets` → 201、`stats["assets_used"]` 是上面的 JSON；帶 `"assets": "garbage"` → 201、`stats["assets_used"] is None`；不帶 → 201、`None`；DCCS 帶 → `"assets_used" not in stats`。
- [ ] **Step 2: 寫失敗的 DB 測試**（`test_session_checkpoint_upgrade.py`，`payload()` 加 `assets=None` 參數，有值時放進 `data["assets"]`；`stored()` 多選 `r.assets_used`）：
  - `test_assets_used_is_stored_and_upgraded_with_final`：第 3 關 `{"shown":["a.png"]}`、第 6 關 `{"shown":["a.png","b.png"]}` → 存的是第 6 關的 JSON。
  - `test_final_without_assets_keeps_midway_assets`：第 3 關有、第 6 關沒帶 → 保留第 3 關的 JSON。
  - `test_old_client_without_assets_stores_null`：只送沒帶 `assets` 的第 6 關 → `assets_used is None`。
- [ ] **Step 3: 跑測試確認失敗**：`.venv/Scripts/python -m pytest tests/test_assets_used.py tests/test_session_checkpoint_upgrade.py -q`（本機沒有測試庫時 DB 測試會跳過，靠 CI；單元與路由測試要先失敗）。
- [ ] **Step 4: 實作**
  - `assets_used.py`：照 Global Constraints 驗證；不合格 `logger.warning("assets 格式不對，改存 NULL：game=%s", game_name)`。
  - `sessions.py`：`UnityGamePayload` 加 `assets: Any = None`；`persist_unity_session` 在 `unity_core_stats` 之後：`if game_name in ASSETS_USED_GAMES: stats["assets_used"] = normalize_assets_used(game_name, data.assets)`。
  - `writes.py`：結果表欄位用 `CORE_STAT_COLUMNS + RESULT_EXTRA_COLUMNS.get(table_name, ())`；`upgrade_session_stats` 的額外欄位寫成 `r.assets_used = COALESCE(%s, r.assets_used)`。
  - `schema.sql`：`dat_result`、`eft_result` 在 `focus_ms` 之後（DAT 在最後一個 `DAT_*` 欄位之後、主鍵之前）加 `` `assets_used` text DEFAULT NULL ``。
  - `database-schema.md`：ALTER（`ADD COLUMN IF NOT EXISTS assets_used text DEFAULT NULL`，兩張表），上線順序：手動備份 → root 對 Railway 的 `AttentionLessonPlan` 與 `AttentionLessonPlan_test` 執行 → 合併。
- [ ] **Step 5: 跑測試確認通過**：`.venv/Scripts/python -m pytest -q`（全套），預期沒有失敗；DB 測試在 CI 跑。
- [ ] **Step 6: Commit**：`後端：成績帶的素材紀錄寫進 assets_used（#154）`

### Task 3: 前端共用的記錄器與素材查詢狀態

**Files:**
- Create: `shared/assets-used.js`
- Modify: `shared/api.js`（新增 `fetchAssets`，`fetchAssetFiles` 改成呼叫它）
- Test: `tests/frontend/unit/assets-used.test.mjs`（新）、`tests/frontend/unit/assets.test.mjs`

**Interfaces:**
- Produces: `WebGameApi.fetchAssets(game, { player = 1, timeoutMs = 5000 } = {}) -> Promise<{ files: string[], fallback: null | 'asset-timeout' | 'asset-unavailable' }>`：逾時 → `asset-timeout`；沒 token、fetch 丟例外、`!res.ok`、JSON 壞掉、`available === false` → `asset-unavailable`；其他 → `null`。`fetchAssetFiles` 行為不變（回 `files`）。
- Produces: `globalThis.WebGameAssetsUsed = { createTracker(), assetName(src) }`。tracker：`setFallback(reason)`（只記第一次的非 null 值）、`markShown(src)`（依出現順序、不重複）、`markFailed(src)`（只記上傳的圖、不重複）、`startRound()`（清空 `shown`，保留 `fallback` 與 `failed`）、`snapshot() -> { shown, fallback, failed? }`（回傳新物件，之後的記錄不影響已取出的快照）。
- 檔案寫成 `(function (global) { ... })(globalThis);`，classic script 與 ES module 的副作用 import 都能用。

- [ ] **Step 1: 寫失敗的測試** `assets-used.test.mjs`（用 `vm.runInNewContext` 載入，同 `assets.test.mjs` 的做法）：
  - `assetName('https://assets.example/uploads/S1/DAT/%E8%B2%93-20261218.png') === '貓-20261218.png'`；`assetName('assets/animals/rabbit.png') === 'builtin:rabbit.png'`；`assetName('https://a.example/x/%E8.png') === '%E8.png'`。
  - 依序 `markShown(上傳A)`、`markShown(內建兔)`、`markShown(上傳A)` → `snapshot()` 是 `{ shown: ['A.png', 'builtin:rabbit.png'], fallback: null }`（沒有 `failed` 鍵）。
  - `markFailed(上傳B)` 後 → `fallback: 'image-failed', failed: ['B.png']`；再 `setFallback('asset-timeout')` → `fallback: 'asset-timeout'`；`markFailed('assets/animals/cat.png')` 不記。
  - `startRound()` 後 `shown` 是 `[]`、`failed` 與 `fallback` 還在；先取的快照不被之後的 `markShown` 改到。
  - `assets.test.mjs` 補 `fetchAssets`：正常 → `{ files: [...], fallback: null }`；`available: false` → `asset-unavailable`；500、`json()` 丟例外、fetch 丟例外、沒 token → `asset-unavailable`；逾時（沿用現有 timeout 測試的寫法）→ `{ files: [], fallback: 'asset-timeout' }`。
- [ ] **Step 2: 跑測試確認失敗**：`cd tests/frontend && node --test unit/assets-used.test.mjs unit/assets.test.mjs`。
- [ ] **Step 3: 實作** `shared/assets-used.js` 與 `fetchAssets`（`fetchAssetFiles = async (...args) => (await fetchAssets(...args)).files`，匯出到 `WebGameApi`）。
- [ ] **Step 4: 跑測試確認通過**：同上，再跑 `npm run test:unit`。
- [ ] **Step 5: Commit**：`前端：共用的素材紀錄器，素材查詢分出逾時與失敗（#154）`

### Task 4: 動物追擊令（單人、雙人）記下看到的圖

**Files:**
- Modify: `shared/dat-assets.js`（`fetchAssetList`、`setImage`、新增 `trackImage`）
- Modify: `DAT_single/DAT_single.js`、`DAT_single/DAT_single.html`
- Modify: `DAT_double/js/game.js`、`DAT_double/js/main.js`、`DAT_double/DAT_double.html`
- Test: `tests/unit/dat-assets.test.js`、`tests/e2e/dat-assets.test.js`（必要時調整其他斷言成績本文的 `tests/e2e/dat-*.test.js`）

**Interfaces:**
- Consumes: Task 3 的 `WebGameApi.fetchAssets`、`WebGameAssetsUsed.createTracker`。
- Produces: `DatAssets.fetchAssetList(player, defaults, timeoutMs = 5000, tracker = null)`（回傳值不變；`tracker?.setFallback(fallback)`）；`DatAssets.trackImage(img, tracker)`：之後對這個 `img` 的 `setImage` 在真的套用時 `markShown(result)`，`result !== src` 時 `markFailed(src)`。
- Produces: 成績 `data.assets = tracker.snapshot()`（單人 `saveGameDataToBackend`、雙人 `saveRun`）。

- [ ] **Step 1: 寫失敗的單元測試**（`tests/unit/dat-assets.test.js`，替身改成 `fetchAssets`）：替身回 `{ files: [], fallback: 'asset-timeout' }` → `fetchAssetList(1, defaults, 5000, tracker)` 回 defaults，`tracker.snapshot().fallback === 'asset-timeout'`；回 `{ files: [A, B], fallback: null }` → 回 `[A, B]`，`fallback` 仍是 null。
- [ ] **Step 2: 寫失敗的瀏覽器測試**（`tests/e2e/dat-assets.test.js`，沿用 helpers 的素材替身）：素材清單兩張、都載得到，打完存檔的 `data.assets.shown[0]` 是第一張的檔名、`fallback === null`；`/api/assets/me` 掛住 → `shown[0] === 'builtin:rabbit.png'`、`fallback === 'asset-timeout'`；第一張圖 404 → `shown[0] === 'builtin:rabbit.png'`、`fallback === 'image-failed'`、`failed` 有那張的檔名；雙人模式兩位玩家素材不同 → 各自的成績本文只有自己的檔名。
- [ ] **Step 3: 跑測試確認失敗**：`cd tests && node --test unit/dat-assets.test.js && node --test --test-concurrency=1 e2e/dat-assets.test.js`。
- [ ] **Step 4: 實作**
  - 單人：模組層建立 tracker，`trackImage($('animal-image'), tracker)`；`fetchStudentAssets` 傳 tracker；初始預載後 `finalAnimalSrc !== animalAssetUrl` 時 `tracker.markFailed(animalAssetUrl)`；`startGame` 一開頭 `tracker.startRound()`（在重設圖片的 `setImage` 之前）；成績本文加 `assets`。
  - 雙人：`createPlayer` 內建立 tracker、對自己的 `img` 呼叫 `trackImage`，回傳物件多一個 `assetsTracker`；`resetPlayerState(_, resetAnimal=true)` 先 `startRound()`；`main.js` 的 `fetchStudentAssetList` 傳 `players[i].assetsTracker`，初始預載失敗時 `markFailed`；`saveRun` 成績本文加 `assets`。
  - HTML：在 `dat-assets.js` 之前載入 `../shared/assets-used.js`，`dat-assets.js?v=4` 改 `v=5`。
- [ ] **Step 5: 跑測試確認通過**：`cd tests && npm test`（全部單元 + DAT 瀏覽器測試）。
- [ ] **Step 6: Commit**：`動物追擊令：成績記下這一局看到的動物圖（#154）`

### Task 5: 漂浮泡泡（單人、雙人）記下看到的箭頭

**Files:**
- Modify: `shared/eft-assets.js`（新增 `resolveArrowAssetsWithReport`，`preloadEftAssets` 改回傳報告）
- Modify: `shared/eft-player.js`（tracker、`setArrowAssets`、`assetsSnapshot`）
- Modify: `EFT_single/EFT_single.js`、`EFT_double/EFT_double.js`
- Test: `tests/frontend/e2e/eft-assets.spec.mjs`、`tests/frontend/e2e/eft-player.spec.mjs`（必要時 `eft-single.spec.mjs`、`eft-double.spec.mjs` 的成績本文斷言）

**Interfaces:**
- Consumes: Task 3 的 `fetchAssets`、`WebGameAssetsUsed`（`eft-player.js` 開頭 `import './assets-used.js';`）。
- Produces: `resolveArrowAssetsWithReport(player = 1) -> Promise<{ arrows: string[], fallback: null | 'asset-timeout' | 'asset-unavailable', failed: string[] }>`；`resolveArrowAssets(player)` 回傳值不變（`arrows`）；`preloadEftAssets(options) -> Promise<{ arrows, fallback, failed }>`。`getArrowAssets` 內部改用 `fetchAssets`，快取 `{ files, fallback }`。
- Produces: player 的 `setArrowAssets(assets, { fallback = null, failed = [] } = {})`、`assetsSnapshot()`；`renderAnswerBubbles` 每次畫箭頭 `markShown(該箭頭 src)`；`resetGame` 呼叫 `startRound()`。
- Produces: 成績 `data.assets = player.assetsSnapshot()`（單人與雙人的 `savePlayerRun`）。

- [ ] **Step 1: 寫失敗的測試**：`eft-assets.spec.mjs` 改斷言 `preloadEftAssets` 回 `{ arrows, fallback, failed }`；`/api/assets/me` 掛住 → `fallback === 'asset-timeout'`；上傳的箭頭 404 → `failed` 有它、`arrows` 該位置換成內建。`eft-player.spec.mjs`：`setArrowAssets([內建0, 上傳A], { failed: [] })`，答對 5 題後 `assetsSnapshot().shown` 依序是 `['builtin:箭頭00.png', 'A.png']`、`fallback === null`。單人成績本文帶 `assets`。
- [ ] **Step 2: 跑測試確認失敗**：`cd tests/frontend && npx playwright test --config e2e/playwright.config.mjs eft-assets eft-player`。
- [ ] **Step 3: 實作**（照 Interfaces；EFT_single 用 `preloadEftAssets` 的報告呼叫 `setArrowAssets(report.arrows, report)`；EFT_double 用 `resolveArrowAssetsWithReport`，並把 `report.arrows` 交給 `getEftAssetPaths`）。
- [ ] **Step 4: 跑測試確認通過**：`cd tests/frontend && npm test`。
- [ ] **Step 5: Commit**：`漂浮泡泡：成績記下這一局看到的箭頭（#154）`

### Task 6: 全部測試、文件與 PR

**Files:**
- Modify: `backend/docs/backend-reference.md`（`POST /api/sessions` 的 `data.assets`）
- Modify: `tests/README.md`（若它列出每個測試檔的用途）

- [ ] **Step 1: 全部跑一次**：`cd backend && .venv/Scripts/python -m pytest -q`；`cd tests && npm test`；`cd tests/frontend && npm test`；`cd DCCS_single/tests && npm test`、`cd tools/tgame-tests && npm test`（確認沒被波及）。全部 PASS。
- [ ] **Step 2: 補文件**，commit：`文件：成績的 assets 與上線步驟（#154）`
- [ ] **Step 3: 推上去開 PR**（`Closes #154`）。PR 說明寫明合併前要做的上線步驟：手動備份 → root 對 Railway 的 `AttentionLessonPlan` 與 `AttentionLessonPlan_test` 加欄位 → 再合併。
