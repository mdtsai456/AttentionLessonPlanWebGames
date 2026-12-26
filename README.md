# Attention Lesson Plan WebGames

注意力教案的網頁遊戲。學生登入後選單人或雙人，再進入遊戲；老師登入後看自己場域學生的進度。成績寫進 MariaDB，由 `backend/` 的 API 負責。

各資料夾的玩法、規則與實作寫在該資料夾的 README。這份只說明目錄、每個資料夾做什麼、哪件事看哪份文件，以及怎麼把專案跑起來。

## 使用流程

1. 開啟網站根目錄 `/`，會轉到登入頁 `Home/`。頁面都由後端提供，見「本機啟動」。
2. `Home/` 選擇學生或老師。學生再選單人或雙人。
3. 學生進入 `Select/` 選遊戲。選完先到該遊戲資料夾的說明頁 `tutorial.html`（兩種模式共用一份），再進遊戲。
4. 老師進入 `Teacher_platform/` 看學生進度。
5. 遊戲結束後，頁面透過 `shared/` 把成績送到 `backend/`。

雙人是同一台裝置、兩位學生各自登入。雙人沒有「指令出擊」。

## 目錄

```text
.
├── CLAUDE.md                  給 Claude 的協作規則
├── Dockerfile                 正式站（Railway）的建置方式
├── package.json               ESLint、單元測試與 Playwright 的套件與指令
├── eslint.config.mjs          ESLint 規則
├── playwright.config.mjs      瀏覽器測試設定（每個範圍一個 project）
├── Home/                      登入：身份、單人／雙人
├── Select/                    學生選遊戲、看當天進度
├── Teacher_platform/          老師看學生進度
├── shared/                    登入守門、API、計時與共用畫面
├── DCCS/                      賽道攔截（單人、雙人共用引擎、關卡、素材）
├── DAT/                       動物追擊令（單人、雙人、說明頁）
├── EFT/                       漂浮泡泡（單人、雙人、說明頁）
├── TGame/                     勇闖迷宮（單人、雙人、說明頁）
├── IM/                        指令出擊（只有單人）
├── backend/                   FastAPI，讀寫 MariaDB
├── docs/                      ADR（為什麼這樣設計）、審查截圖
├── tools/                     產生 DCCS 關卡清單（manifest.json）與字型切片
└── tests/                     前端單元測試與瀏覽器測試
```

頁面之間用相對路徑互相引用。部署或本機掛載時要保留這層目錄，不要把單一遊戲資料夾單獨抽出來開。

## 資料夾

| 資料夾 | 畫面上的名稱 | 做什麼 |
| --- | --- | --- |
| `Home/` | 登入 | 學生或老師登入。學生接著選單人／雙人。說明見 `Home/README.md`|
| `Select/` | 選擇遊戲 | 列出可玩的遊戲與當天進度。雙人要兩人選同一個遊戲才進入。 說明見 `Select/README.md`|
| `Teacher_platform/` | 學生進度 | 老師查看自己場域學生的場次與報告。說明見 `Teacher_platform/README.md` |
| `shared/` | — | 各頁共用的登入檢查、後端位址、成績送出、離開確認、計時與過關畫面。說明見 `shared/README.md` |
| `DCCS/` | 賽道攔截 | 單人頁 `single.html`、雙人頁 `double.html`，共用一份引擎、關卡表與素材。說明見 `DCCS/README.md`、`DCCS/SPEC.md`。 |
| `DAT/` | 動物追擊令 | 單人 `single.html`、雙人 `double.html`、兩種模式共用的說明頁 `tutorial.html`。說明見 `DAT/README.md`。 |
| `EFT/` | 漂浮泡泡 | 單人 `single.html`、雙人 `double.html`、兩種模式共用的說明頁 `tutorial.html`。說明見 `EFT/README.md`。 |
| `TGame/` | 勇闖迷宮 | 單人 `single.html`、雙人 `double.html`、兩種模式共用的說明頁 `tutorial.html`。說明見 `TGame/README.md`。 |
| `IM/` | 指令出擊 | 只有單人版 `single.html` 與說明頁 `tutorial.html`。說明見 `IM/README.md` |
| `backend/` | — | 登入、成績、學生報告 API。說明見 `backend/README.md`。 |
| `tools/` | — | `build_manifest.py` 依 `DCCS/` 的關卡表與素材產生 `manifest.json`；`build_fonts.py` 把 `tools/fonts/` 的完整字型切成 `shared/fonts/` 的小檔（說明見 [`shared/README.md`](shared/README.md)）。 |
| `tests/` | — | 前端的自動化測試：單元測試、全站流程與各遊戲的瀏覽器測試，共用一個假後端。說明見 `tests/README.md`。 |

選單代號、資料夾和成績代號一致：動物追擊令送 `DAT`，漂浮泡泡送 `EFT`，指令出擊送 `IM`。前端的遊戲清單只有 `shared/games.js` 一份。

| 選單代號 | 畫面名稱 | 資料夾 |
| --- | --- | --- |
| `DCCS` | 賽道攔截 | `DCCS/` |
| `DAT` | 動物追擊令 | `DAT/` |
| `EFT` | 漂浮泡泡 | `EFT/` |
| `TGame` | 勇闖迷宮 | `TGame/` |
| `IM` | 指令出擊 | `IM/` |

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
| 為什麼這樣設計 | [`docs/adr/`](docs/adr/) |
| 給分析平台的匯出 | [`backend/docs/analysis-export.md`](backend/docs/analysis-export.md) |
| 場域名錄怎麼維護 | [`backend/docs/school-directory.md`](backend/docs/school-directory.md) |
| 前端共用模組 | [`shared/README.md`](shared/README.md) |
| 各遊戲的玩法、成績欄位與實作 | 各遊戲資料夾的 README；賽道攔截的遊戲規則另寫在 [`DCCS/SPEC.md`](DCCS/SPEC.md) |
| 怎麼跑測試 | 下面的「測試」與各測試資料夾的 README |

`unity-integration-guide.md` 是給 repo 以外的人看的，所以保留他們用得到的端點，並註明以哪份為準。

ADR 的本文是寫下當時的紀錄，不跟著程式更新；被推翻的部分寫在各 ADR 文末的補記。已完成的計畫與規格（原本的 `backend/docs/superpowers/`、`docs/superpowers/`）和過期的進度快照（`backend/docs/next-steps.md`、`backend/docs/progress-2026-09-08.md`、`tests/EVALUATION.md`）在 #199 刪掉了，要查就看 git 歷史，例如 commit `6da0836`。`DCCS/SPEC.md` 也在 #199 只留下遊戲規則，原本的模組 API、`manifest.json` 格式與驗收條件刪掉了（程式、`DCCS/README.md` 與測試都已寫了），舊版見 commit `14a4a1b`。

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

`/app/` 底下掛的是白名單裡的頁面目錄（`Home`、`Select`、各遊戲、`shared` 等），例如賽道攔截是 <http://127.0.0.1:5001/app/DCCS/single.html>。

`/app/` 的檔案預設帶 `Cache-Control: no-cache`：瀏覽器每次載入都先問伺服器，沒變回 `304`、改過就拿新版。原始檔裡的網址都不寫 `?v=` 版號（#174、#184）：後端送出 HTML 時自動替樣式表與一般腳本加上內容雜湊（`main.py` 的 `versioned_html`），帶對版號的網址一年內不必再問，換頁少等一趟來回；內容一改，HTML 裡的版號就跟著變。ES 模組的版號放在路徑（`/app/~1a2b3c4d/DCCS/js/main.js`），模組之間的相對 import 才會跟著帶；它是全站 `.js` 的雜湊，任何一支改了就一起換。圖片沒有版號，瀏覽器放一天：**換內建圖片的內容時要一起換檔名**，沿用舊檔名的話，看過舊圖的裝置最多一天後才會換。ETag 依檔案內容算，沒改過的檔案重新部署後照樣回 `304`。另一種不必再問的是檔名帶內容雜湊的檔案（目前是 `shared/fonts/` 的字型與 `shared/posters/` 的海報）：內容一變檔名就變，所以回「一年內不必再問」，換頁時不重新驗證。

改過 `DCCS/levels.json` 或 `DCCS/assets/` 後，要重產關卡清單並一起 commit（CI 會檢查）：

```bash
python tools/build_manifest.py
```

## 正式環境

正式環境在 Railway（原本的 Zeabur 部署已停用）。專案 `WebGames` 的 `webgames` 服務跟著 `main` 分支，由後端同時提供前端頁面與 API，資料庫是同專案的 `mariadb` 服務：

- 建置：根目錄的 [`Dockerfile`](Dockerfile)。Railway 看到它就用它建置，照 `backend/uv.lock` 裝相依套件（`uv sync --locked --no-dev`），再用 uvicorn 在 8080 埠啟動。Railway 後台只設 healthcheck 路徑 `/health` 與下面的 CDN：新版通過檢查才換上去，沒通過就繼續跑舊版（#198）。`/health` 會實際連資料庫的讀取、寫入兩個帳號，所以資料庫位址或帳密設錯的版本不會換上去。
  容器用 `app` 帳號跑，不用 root：`/app` 底下的檔案屬於 root，`app` 只能讀。兩個基底映像都釘了 digest，怎麼換寫在 `Dockerfile` 開頭（#236）。
- `main` 有新 commit 時，前端、後端測試都通過才部署（`webgames` 服務的 Wait for CI，2026-12-26 起）：等的時候部署顯示 `WAITING`，約 10～15 分鐘；任一項失敗就不部署，繼續跑舊版。`webgames-test` 沒有開，照樣一更新就部署。新版有問題時，在 Railway 的 `webgames` 服務 → Deployments，對上一個成功的部署按 **Rollback**。
- CDN（2026-12-26 起，`webgames` 與 `webgames-test` 設定相同，在服務的 Settings → Edge）：Enable CDN Caching 開、HTML Caching 設 Never、Default TTL 30 分鐘、Purge Cache on Deploy 設全部清除。
  - 可以放著不問的檔案（帶對版號的樣式表、腳本與 ES 模組、檔名帶雜湊的字型與海報、圖片）會由離使用者最近的節點送；部署時全部清除，圖片不會留著舊的。實測標了 `no-cache` 的檔案（HTML、`manifest.json`、題庫 CSV）與 `no-store` 的 `/api/` 都不存，照樣每次問後端，所以改版後不會拿到舊檔。
  - 看回應的 `x-cache`：`HIT` 是節點送的，`DYNAMIC` 是沒有存。節點送的請求不會進 `webgames` 的 HTTP 紀錄；`/api/` 一律會進。
  - 要停用就關掉 Enable CDN Caching，不必重新部署。
- 登入頁：<https://webgames-production-a67122fc.up.railway.app/app/Home/index.html>
- 頁面在 `/app/` 底下，API 走同一個網域的 `/api`。後端不設 CORS，沒有把前端放在別的網域的部署方式（#198）。
- 後端只提供白名單內的前端目錄（見 `backend/main.py`），不會提供 `backend/`、`tests/`、`tools/`；每個回應都帶安全標頭（含 HSTS，瀏覽器之後一年內直接走 HTTPS）。Content-Security-Policy 只准執行本站的 `.js` 檔，圖片只准本站、`data:` 與 `ASSET_API_BASE` 的素材平台，規則在 [`backend/csp.json`](backend/csp.json)、理由寫在 [`backend/csp.py`](backend/csp.py)（#236）；瀏覽器測試跑在同一份規則下，有任何違規就失敗。換素材平台的網址後要重新部署，CSP 才會換成新的主機。Railway 用 HTTPS 收件、HTTP 轉進來，後端照 `X-Forwarded-Proto` 認定原本是 HTTPS，補斜線的轉址不會轉到 `http://`。
- 登入帳號與維運方式見 [`backend/README.md`](backend/README.md) 的「Railway 站登入帳號」。
- 動物追擊令、漂浮泡泡的學生素材放在另一個服務：[素材平台](https://attentionlessonplan-production.up.railway.app/)（Railway 專案 `AttentionLessonPlan`，原始碼 `mdtsai456/AttentionLessonPlan`）。後端 `/api/assets/me` 用學生的登入帳號向它查，位址設在 `webgames` 服務的環境變數 `ASSET_API_BASE`，沒設就一律用內建圖片。金鑰 `ASSET_API_KEY` 和網址的規則見 [`backend/README.md`](backend/README.md) 的「素材平台的連線」。
- 上傳素材：老師打開素材平台，用老師平台的帳號密碼登入，從下拉選單選自己學校的學生。選單寫成「S017（G1_S01）」：前面是學生的**登入帳號**，括號裡是年級和個案編號，素材存在登入帳號底下。老師只看得到、只能上傳和刪除自己學校的學生；剛新增的學生要重新登入素材平台才會出現。維護者用素材平台自己的 `admin` 帳號，可以動所有學生。
  - 素材平台把帳號密碼送到這裡的 `POST /api/service/asset-login` 核對，不會建立登入，所以不會把老師從老師平台踢出去；錯太多次和老師平台共用同一把鎖。兩個 Railway 專案的環境變數 `ASSET_SERVICE_KEY` 要設同一個值，見 [ADR 0007](docs/adr/0007-asset-platform-teacher-login.md)。
  - 誰在什麼時候上傳、刪除了哪張圖，記在素材平台的 `/data/audit.jsonl`；刪除的圖搬進 `/data/trash/`，可以手動還原。查看方式見素材平台的 README。

## 測試

| 範圍 | 位置 | 怎麼跑 |
| --- | --- | --- |
| 後端 API 與資料庫 | `backend/` | `uv run pytest -q`（須設定名稱以 `_test` 結尾的 `TEST_DB_NAME`） |
| 前端 ESLint | 根目錄 | `npm ci && npm run lint`（規則與跨檔案的全域名稱在 `eslint.config.mjs`；新增 `window.WebGameXxx` 這類全域名稱時要一起加） |
| 前端單元測試（共用程式、動物追擊令、賽道攔截） | `tests/unit/`、`tests/dccs/` | 在根目錄 `npm run test:unit` |
| 登入、選遊戲、存檔、老師平台 | `tests/site/` | 在根目錄 `npx playwright test --project=site` |
| 賽道攔截 | `tests/dccs/` | 在根目錄 `npx playwright test --project=dccs` |
| 動物追擊令 | `tests/dat/` | 在根目錄 `npx playwright test --project=dat` |
| 勇闖迷宮 | `tests/tgame/` | 在根目錄 `npx playwright test --project=tgame` |

瀏覽器測試全部用根目錄的 `package.json` 與 `playwright.config.mjs`，第一次先在根目錄 `npm ci && npx playwright install chromium`。環境變數、共用的假後端與 helpers 寫在 [`tests/README.md`](tests/README.md)，不在這份重複。
