# Attention Lesson Plan WebGames

注意力教案的網頁遊戲。學生登入後選單人或雙人，再進入遊戲；老師登入後看自己場域學生的進度。成績寫進 MariaDB，由 `backend/` 的 API 負責。

各資料夾的玩法、規則與實作寫在該資料夾的 README。這份只說明目錄、每個資料夾做什麼、哪件事看哪份文件，以及怎麼把專案跑起來。

## 使用流程

1. 開啟網站根目錄 `/`，會轉到登入頁 `Home/`。頁面都由後端提供，見「本機啟動」。
2. `Home/` 選擇學生或老師。學生再選單人或雙人。
3. 學生進入 `Select/` 選遊戲。選完先到 `Tutorial/` 的說明頁，再進對應遊戲。
4. 老師進入 `Teacher_platform/` 看學生進度。
5. 遊戲結束後，頁面透過 `shared/` 把成績送到 `backend/`。

雙人是同一台裝置、兩位學生各自登入。雙人沒有「指令出擊」。

## 目錄

```text
.
├── CLAUDE.md                  給 Claude 的協作規則
├── Dockerfile                 正式站（Railway）的建置方式
├── package.json               ESLint（設定在 eslint.config.mjs）
├── Home/                      登入：身份、單人／雙人
├── Select/                    學生選遊戲、看當天進度
├── Teacher_platform/          老師看學生進度
├── Tutorial/                  各遊戲開始前的說明頁
├── shared/                    登入守門、API、計時與共用畫面
├── DCCS_single/               賽道攔截・單人（引擎、關卡、素材）
├── DCCS_double/               賽道攔截・雙人入口
├── DAT_single/                動物追擊令・單人
├── DAT_double/                動物追擊令・雙人
├── EFT_single/                漂浮泡泡・單人
├── EFT_double/                漂浮泡泡・雙人
├── TGame_single/              勇闖迷宮・單人
├── TGame_double/              勇闖迷宮・雙人
├── IM_single/                 指令出擊（只有單人）
├── backend/                   FastAPI，讀寫 MariaDB
├── docs/                      審查截圖
├── tools/                     產生 DCCS 關卡清單、勇闖迷宮測試
└── tests/                     前端單元測試與瀏覽器測試
```

頁面之間用相對路徑互相引用。部署或本機掛載時要保留這層目錄，不要把單一遊戲資料夾單獨抽出來開。

## 資料夾

| 資料夾 | 畫面上的名稱 | 做什麼 |
| --- | --- | --- |
| `Home/` | 登入 | 學生或老師登入。學生接著選單人／雙人。說明見 `Home/README.md`|
| `Select/` | 選擇遊戲 | 列出可玩的遊戲與當天進度。雙人要兩人選同一個遊戲才進入。 說明見 `Select/README.md`|
| `Teacher_platform/` | 學生進度 | 老師查看自己場域學生的場次與報告。說明見 `Teacher_platform/README.md` |
| `Tutorial/` | 遊戲說明 | 選完遊戲後的規則頁，確認後才進入遊戲本體。說明見 `Tutorial/README.md` |
| `shared/` | — | 各頁共用的登入檢查、後端位址、成績送出、離開確認、計時與過關畫面。說明見 `shared/README.md` |
| `DCCS_single/` | 賽道攔截 | 單人。說明見 `DCCS_single/README.md`、`DCCS_single/SPEC.md`。 |
| `DCCS_double/` | 賽道攔截・雙人 | 雙人。自己有一份引擎、關卡表與素材，擺法和單人相同。說明見 `DCCS_double/README.md` |
| `DAT_single/` | 動物追擊令 | 單人。說明見 `DAT_single/README.md`。 |
| `DAT_double/` | 動物追擊令・雙人 | 雙人。說明見 `DAT_double/README.md`。 |
| `EFT_single/` | 漂浮泡泡 | 單人。說明見 `EFT_single/README.md`。 |
| `EFT_double/` | 漂浮泡泡・雙人 | 雙人。與單人共用 `shared/` 裡的玩家流程。說明見 `EFT_double/README.md` |
| `TGame_single/` | 勇闖迷宮 | 單人。 說明見 `TGame_single/README.md`|
| `TGame_double/` | 勇闖迷宮・雙人 | 雙人。 說明見 `TGame_double/README.md`|
| `IM_single/` | 指令出擊 | 只有單人版。說明見 `IM_single/README.md` |
| `backend/` | — | 登入、成績、學生報告 API。說明見 `backend/README.md`。 |
| `tools/` | — | `build_manifest.py` 依 `DCCS_single/`、`DCCS_double/` 各自的關卡表產生 `manifest.json`。`tools/tgame-tests/` 是舊的勇闖迷宮瀏覽器測試，已改用 `tests/tgame/`，#190 搬完資料夾後刪掉。 |
| `tests/` | — | 遊戲規則與全站登入、流程、存檔的自動化測試。說明見 `tests/README.md`。 |

選單代號、資料夾和成績代號一致：動物追擊令送 `DAT`，漂浮泡泡送 `EFT`。

| 選單代號 | 畫面名稱 | 資料夾 |
| --- | --- | --- |
| `DCCS` | 賽道攔截 | `DCCS_single/`、`DCCS_double/` |
| `DAT` | 動物追擊令 | `DAT_single/`、`DAT_double/` |
| `EFT` | 漂浮泡泡 | `EFT_single/`、`EFT_double/` |
| `TGame` | 勇闖迷宮 | `TGame_single/`、`TGame_double/` |
| `InstructionGame` | 指令出擊 | `IM_single/` |

成績怎麼送、素材怎麼抓，寫在各遊戲資料夾的 README。

## 文件地圖

每件事只有一份文件寫完整，其他地方只放連結。改到 API 端點、請求或回應欄位、資料表、環境變數或部署設定時，同一個 PR 要更新下表對應的那份。

| 想知道 | 以這份為準 |
| --- | --- |
| 有哪些 API 端點、後端模組在哪個檔案 | [`backend/docs/backend-reference.md`](backend/docs/backend-reference.md) |
| 某支 API 的請求與回應欄位、狀態碼 | [`backend/docs/frontend-integration-guide.md`](backend/docs/frontend-integration-guide.md) |
| 成績怎麼寫入：開局拿票、送成績、回報被退回的成績 | [`backend/docs/unity-integration-guide.md`](backend/docs/unity-integration-guide.md) |
| 資料表與欄位 | [`backend/docs/database-schema.md`](backend/docs/database-schema.md) |
| 資料庫帳號與權限、Railway 站帳號、備份與還原 | [`backend/README.md`](backend/README.md) |
| 名詞：Session、pair、成績票、被退回的成績…… | [`backend/CONTEXT.md`](backend/CONTEXT.md) |
| 為什麼這樣設計 | [`backend/docs/adr/`](backend/docs/adr/) |
| 給分析平台的匯出 | [`backend/docs/analysis-export.md`](backend/docs/analysis-export.md) |
| 中介平台（DMS）串接 | [`backend/docs/dms-integration-notes.md`](backend/docs/dms-integration-notes.md) |
| 場域名錄怎麼維護 | [`backend/docs/school-directory.md`](backend/docs/school-directory.md) |
| 前端共用模組 | [`shared/README.md`](shared/README.md) |
| 各遊戲的玩法與實作 | 各遊戲資料夾的 README；賽道攔截另有 [`DCCS_single/SPEC.md`](DCCS_single/SPEC.md) |
| 怎麼跑測試 | 下面的「測試」與各測試資料夾的 README |

`dms-integration-notes.md` 和 `unity-integration-guide.md` 是給 repo 以外的人看的，所以保留他們用得到的端點，並註明以哪份為準。

ADR 的本文是寫下當時的紀錄，不跟著程式更新；被推翻的部分寫在各 ADR 文末的補記。已完成的計畫與規格（原本的 `backend/docs/superpowers/`、`docs/superpowers/`）和過期的進度快照（`backend/docs/next-steps.md`、`backend/docs/progress-2026-09-08.md`、`tests/EVALUATION.md`）在 #199 刪掉了，要查就看 git 歷史，例如 commit `6da0836`。

## 本機啟動

本機只有一種跑法：啟動後端，由後端在 `/app/` 底下提供所有頁面，API 在同一個網址的 `/api`，和正式站一樣。不要另開靜態伺服器，也不要用 `file://` 直接開 HTML：頁面只會把 API 打到同一個網址。

需要 Python 3.11 以上、[uv](https://docs.astral.sh/uv/)，以及一組可連線的 MariaDB。

```bash
cd backend
cp .env.example .env
```

在 `.env` 填入資料庫帳密，並設定 `SCORE_TICKET_KEY`（成績票的簽章金鑰，至少 32 個字元；沒設或太短，後端不會啟動）。產生方式寫在 `.env.example`。本機前端對測試庫時，`DB_NAME` 指到 `AttentionLessonPlan_test`。欄位說明與測試帳號見 [`backend/README.md`](backend/README.md)。

啟動：

```bash
cd backend
uv sync --group dev
uv run uvicorn main:app --reload --host 127.0.0.1 --port 5001
```

- 登入頁：<http://127.0.0.1:5001/>（轉到 `/app/Home/index.html`）
- API 文件：<http://127.0.0.1:5001/docs>（`backend/.env` 設 `API_DOCS=1` 才有）
- 存活檢查：<http://127.0.0.1:5001/health>

Windows PowerShell 同樣使用上面的指令；複製環境檔可改成 `Copy-Item .env.example .env`。

`/app/` 底下掛的是白名單裡的頁面目錄（`Home`、`Select`、各遊戲、`shared`、`Tutorial` 等），例如賽道攔截是 <http://127.0.0.1:5001/app/DCCS_single/index.html>。

`/app/` 的檔案都帶 `Cache-Control: no-cache`：瀏覽器每次載入都先問伺服器，沒變回 `304`、改過就拿新版。所以各頁與各 import 的網址都不帶 `?v=` 版號（#174、#184）。

改過 `DCCS_single/` 或 `DCCS_double/` 的 `levels.json`、`assets/` 後，要重產關卡清單：

```bash
python tools/build_manifest.py
```

## 正式環境

正式環境在 Railway（原本的 Zeabur 部署已停用）。專案 `WebGames` 的 `webgames` 服務跟著 `main` 分支，由後端同時提供前端頁面與 API，資料庫是同專案的 `mariadb` 服務：

- 建置：根目錄的 [`Dockerfile`](Dockerfile)。Railway 看到它就用它建置，照 `backend/uv.lock` 裝相依套件（`uv sync --locked --no-dev`），再用 uvicorn 在 8080 埠啟動。Railway 後台只留 healthcheck 路徑 `/health`：新版通過檢查才換上去，沒通過就繼續跑舊版（#198）。
- `main` 一有新 commit 就部署，不等 CI。新版有問題時，在 Railway 的 `webgames` 服務 → Deployments，對上一個成功的部署按 **Rollback**。
- 登入頁：<https://webgames-production-a67122fc.up.railway.app/app/Home/index.html>
- 頁面在 `/app/` 底下，API 走同一個網域的 `/api`。後端不設 CORS，沒有把前端放在別的網域的部署方式（#198）。
- 後端只提供白名單內的前端目錄（見 `backend/main.py`），不會提供 `backend/`、`tests/`、`tools/`；每個回應都帶安全標頭（含 HSTS，瀏覽器之後一年內直接走 HTTPS）。Railway 用 HTTPS 收件、HTTP 轉進來，後端照 `X-Forwarded-Proto` 認定原本是 HTTPS，補斜線的轉址不會轉到 `http://`。
- 登入帳號與維運方式見 [`backend/README.md`](backend/README.md) 的「Railway 站登入帳號」。
- 動物追擊令、漂浮泡泡的學生素材放在另一個服務：[素材平台](https://attentionlessonplan-production.up.railway.app/)（Railway 專案 `AttentionLessonPlan`，原始碼 `mdtsai456/AttentionLessonPlan`）。後端 `/api/assets/me` 用學生的登入帳號向它查，位址設在 `webgames` 服務的環境變數 `ASSET_API_BASE`，沒設就一律用內建圖片。
- 上傳素材：老師打開素材平台，用老師平台的帳號密碼登入，從下拉選單選自己學校的學生。選單寫成「S017（G1_S01）」：前面是學生的**登入帳號**，括號裡是年級和個案編號，素材存在登入帳號底下。老師只看得到、只能上傳和刪除自己學校的學生；剛新增的學生要重新登入素材平台才會出現。維護者用素材平台自己的 `admin` 帳號，可以動所有學生。
  - 素材平台把帳號密碼送到這裡的 `POST /api/service/asset-login` 核對，不會建立登入，所以不會把老師從老師平台踢出去；錯太多次和老師平台共用同一把鎖。兩個 Railway 專案的環境變數 `ASSET_SERVICE_KEY` 要設同一個值，見 [ADR 0007](backend/docs/adr/0007-asset-platform-teacher-login.md)。
  - 誰在什麼時候上傳、刪除了哪張圖，記在素材平台的 `/data/audit.jsonl`；刪除的圖搬進 `/data/trash/`，可以手動還原。查看方式見素材平台的 README。

## 測試

| 範圍 | 位置 | 怎麼跑 |
| --- | --- | --- |
| 後端 API 與資料庫 | `backend/` | `uv run pytest -q`（須設定名稱以 `_test` 結尾的 `TEST_DB_NAME`） |
| 前端 ESLint | 根目錄 | `npm ci && npm run lint`（規則與跨檔案的全域名稱在 `eslint.config.mjs`；新增 `window.WebGameXxx` 這類全域名稱時要一起加） |
| 前端單元測試（全站、動物追擊令、賽道攔截） | `tests/frontend/unit/`、`tests/unit/`、`DCCS_single/tests/` | 在根目錄 `npm run test:unit` |
| 登入、選遊戲、存檔、老師平台 | `tests/frontend/e2e/` | 在根目錄 `npx playwright test --project=site` |
| 賽道攔截 | `DCCS_single/tests/` | 在根目錄 `npx playwright test --project=dccs` |
| 動物追擊令 | `tests/dat/` | 在根目錄 `npx playwright test --project=dat` |
| 勇闖迷宮 | `tests/tgame/` | 在根目錄 `npx playwright test --project=tgame` |

瀏覽器測試全部用根目錄的 `package.json` 與 `playwright.config.mjs`，第一次先在根目錄 `npm ci && npx playwright install chromium`。各套測試的環境變數與覆蓋範圍寫在 [`tests/README.md`](tests/README.md) 與對應 README，不在這份重複。
