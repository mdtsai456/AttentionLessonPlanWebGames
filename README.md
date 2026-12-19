# Attention Lesson Plan WebGames

注意力教案的網頁遊戲。學生登入後選單人或雙人，再進入遊戲；老師登入後看自己場域學生的進度。成績寫進 MariaDB，由 `backend/` 的 API 負責。

各資料夾的玩法、規則與實作寫在該資料夾的 README。這份只說明目錄、每個資料夾做什麼，以及怎麼把專案跑起來。

## 使用流程

1. 開啟根目錄 `index.html`，或本機的 `/app/`。兩者都會進到 `Home/`。
2. `Home/` 選擇學生或老師。學生再選單人或雙人。
3. 學生進入 `Select/` 選遊戲。選完先到 `Tutorial/` 的說明頁，再進對應遊戲。
4. 老師進入 `Teacher_platform/` 看學生進度。
5. 遊戲結束後，頁面透過 `shared/` 把成績送到 `backend/`。

雙人是同一台裝置、兩位學生各自登入。雙人沒有「指令出擊」。

## 目錄

```text
.
├── index.html                 入口，轉到 Home/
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
| `tools/` | — | `build_manifest.py` 依 `DCCS_single/`、`DCCS_double/` 各自的關卡表產生 `manifest.json`。`tools/tgame-tests/` 是勇闖迷宮的瀏覽器測試。 |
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

## 本機啟動

需要 Python 3.11 以上、[uv](https://docs.astral.sh/uv/)，以及一組可連線的 MariaDB。後端會一併提供前端頁面，不用另開靜態伺服器。

```bash
cd backend
cp .env.example .env
```

在 `.env` 填入資料庫帳密。本機前端對測試庫時，`DB_NAME` 指到 `AttentionLessonPlan_test`。欄位說明與測試帳號見 [`backend/README.md`](backend/README.md)。

啟動後端（同時提供前端頁面）：

```bash
cd backend
uv sync --group dev
uv run uvicorn main:app --reload --host 127.0.0.1 --port 5001
```

- 登入頁：<http://127.0.0.1:5001/app/>
- API 文件：<http://127.0.0.1:5001/docs>（`backend/.env` 設 `API_DOCS=1` 才有）
- 存活檢查：<http://127.0.0.1:5001/health>

Windows PowerShell 同樣使用上面的指令；複製環境檔可改成 `Copy-Item .env.example .env`。

`/app/` 底下掛的是白名單裡的頁面目錄（`Home`、`Select`、各遊戲、`shared`、`Tutorial` 等）。在 `localhost` 或 `127.0.0.1` 另開靜態伺服器、從根目錄 `index.html` 進入時，前端會把 API 打到同一台機器的 `5001` port。

`/app/` 的檔案都帶 `Cache-Control: no-cache`：瀏覽器每次載入都先問伺服器，沒變回 `304`、改過就拿新版。改了 HTML、JS 或 CSS 不必再把各頁、各 import 的 `?v=` 版號加一；現有的 `?v=` 留著不影響（#174）。

改過 `DCCS_single/` 或 `DCCS_double/` 的 `levels.json`、`assets/` 後，要重產關卡清單：

```bash
python tools/build_manifest.py
```

## 正式環境

正式環境在 Railway（原本的 Zeabur 部署已停用）。專案 `WebGames` 的 `webgames` 服務跟著 `main` 分支，由後端同時提供前端頁面與 API，資料庫是同專案的 `mariadb` 服務：

- 登入頁：<https://webgames-production-a67122fc.up.railway.app/app/Home/index.html>
- 頁面在 `/app/` 底下，API 走同一個網域的 `/api`，不需要設定 `CORS_ALLOW_ORIGINS`。
- 後端只提供白名單內的前端目錄（見 `backend/main.py`），不會提供 `backend/`、`tests/`、`tools/`；每個回應都帶安全標頭（含 HSTS，瀏覽器之後一年內直接走 HTTPS）。Railway 用 HTTPS 收件、HTTP 轉進來，後端照 `X-Forwarded-Proto` 認定原本是 HTTPS，補斜線的轉址不會轉到 `http://`。
- 登入帳號與維運方式見 [`backend/README.md`](backend/README.md) 的「Railway 站登入帳號」。
- 動物追擊令、漂浮泡泡的學生素材放在另一個服務：[素材平台](https://attentionlessonplan-production.up.railway.app/)（Railway 專案 `AttentionLessonPlan`，原始碼 `mdtsai456/AttentionLessonPlan`）。後端 `/api/assets/me` 用學生的登入帳號向它查，位址設在 `webgames` 服務的環境變數 `ASSET_API_BASE`，沒設就一律用內建圖片。
- 上傳素材：老師打開素材平台，用老師平台的帳號密碼登入，從下拉選單選自己學校的學生。選單寫成「S017（G1_S01）」：前面是學生的**登入帳號**，括號裡是年級和個案編號，素材存在登入帳號底下。老師只看得到、只能上傳和刪除自己學校的學生；剛新增的學生要重新登入素材平台才會出現。維護者用素材平台自己的 `admin` 帳號，可以動所有學生。
  - 素材平台把帳號密碼送到這裡的 `POST /api/service/asset-login` 核對，不會建立登入，所以不會把老師從老師平台踢出去；錯太多次和老師平台共用同一把鎖。兩個 Railway 專案的環境變數 `ASSET_SERVICE_KEY` 要設同一個值，見 [ADR 0007](backend/docs/adr/0007-asset-platform-teacher-login.md)。
  - 誰在什麼時候上傳、刪除了哪張圖，記在素材平台的 `/data/audit.jsonl`；刪除的圖搬進 `/data/trash/`，可以手動還原。查看方式見素材平台的 README。

前端若另外放在別的網域，要用 `window.API_BASE_URL` 指定後端位址，並在後端的 `CORS_ALLOW_ORIGINS` 放行該網域（只填 origin，不含路徑或結尾斜線，多個用逗號分隔）。

## 測試

| 範圍 | 位置 | 怎麼跑 |
| --- | --- | --- |
| 後端 API 與資料庫 | `backend/` | `uv run pytest -q`（須設定名稱以 `_test` 結尾的 `TEST_DB_NAME`） |
| 動物追擊令規則與流程 | `tests/` | `cd tests && npm install && npx playwright-core install chromium && npm test` |
| 登入、選遊戲、存檔、舊網址、老師平台 | `tests/frontend/` | `cd tests/frontend && npm install && npx playwright install chromium && npm test` |
| 賽道攔截 | `DCCS_single/tests/` | `cd DCCS_single/tests && npm ci && npx playwright install chromium && npm test` |
| 勇闖迷宮 | `tools/tgame-tests/` | `npm ci --prefix tools/tgame-tests && npm --prefix tools/tgame-tests test` |

各套測試的環境變數與覆蓋範圍寫在對應 README，不在這份重複。
