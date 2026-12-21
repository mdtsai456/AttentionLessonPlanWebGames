# 後端（FastAPI）

WebGames 網站的後端：提供 `/app/` 下的遊戲頁、老師平台與首頁，處理登入、成績寫入（含成績票）與查詢；部署在 Railway 的 `webgames` 服務，`main` 一合併就自動部署。

## 端點

每支端點要什麼驗證、做什麼，一行一支列在 [`docs/backend-reference.md`](docs/backend-reference.md) §1；
登入的規則（失敗次數限制、同時登入上限、帳號格式）也在那裡的 §1.2。
request／response 欄位見 [`docs/frontend-integration-guide.md`](docs/frontend-integration-guide.md)，
寫成績（`POST /api/sessions`、成績票、被退回成績的回報）見 [`docs/unity-integration-guide.md`](docs/unity-integration-guide.md)。
學生的唯一鍵 `(grade, case_id, school)`、單人版／雙人版（`mode`、`pair_id`）等詞彙見 [`CONTEXT.md`](CONTEXT.md)。

## 名錄匯入（場域、老師、學生）

`school`、`teacher`、`student` 三張表的名錄用 `import_roster.py` 匯入（#197）。它**只新增**：

- 一次匯入一種名錄，讀一個 UTF-8 CSV（Excel 選「CSV UTF-8（逗號分隔）」），沒給檔案時讀標準輸入。
  照順序匯入 `schools` → `teachers` → `students`，老師和學生的場域要先在資料庫裡。
- 資料庫裡已經有一模一樣的列就略過，所以可以重跑。
- 和資料庫或同一個檔案裡的其他列衝突時（例如同一個場域代碼、不同的顯示名稱；同一個老師名字出現在
  兩個場域），全部列出來，**這一次什麼都不寫**：一次執行是一個交易。它不更新、不刪除；
  要改既有的資料，用 root 手動改。
- `--dry-run` 只列出會新增哪些列，不寫入。
- 新老師、新學生的登入帳號由資料庫編號產生（`T001`、`S001`……），不用填。密碼隨機產生，資料庫只存雜湊。
  寫入成功後，`account,password,…` 以 CSV 印到標準輸出，只印這一次；新增幾筆、略過幾筆等訊息印到標準錯誤。
  腳本不把密碼寫進任何檔案或日誌。
- 用管理帳號 `DB_ADMIN_USER` 連線（#234，見「資料庫帳號與權限」），只用到 `SELECT`、`INSERT` 和帳號欄的 `UPDATE`，不建表：表要先照 [`schema.sql`](schema.sql) 建好。預設寫 `TEST_DB_NAME`
  （名稱須以 `_test` 結尾），加 `--prod` 才寫 `DB_NAME`。

| 名錄 | 欄位（第一列是欄名，順序不拘） | 說明 |
|---|---|---|
| `schools` | `school`、`display_name`、`sort_order` | `school` 是場域代碼，Unity 與素材平台用同一組字串（[`docs/school-directory.md`](docs/school-directory.md)） |
| `teachers` | `school`、`name` | 同一個名字只能出現在一個場域 |
| `students` | `school`、`grade`、`case_id` | 只有代號，不放姓名。`grade` 不能有底線（`studentKey` 用第一個底線分開年級和個案編號） |

範例是 [`tests/roster/schools.csv`](tests/roster/schools.csv)、[`tests/roster/teachers.csv`](tests/roster/teachers.csv)，
也是測試庫灌回時用的名錄（8 個場域、16 位佔位老師）。對測試庫匯入：

```bash
uv run python import_roster.py schools tests/roster/schools.csv --dry-run
uv run python import_roster.py schools tests/roster/schools.csv
uv run python import_roster.py teachers tests/roster/teachers.csv
```

正式庫的匯入只在收案前做一次，步驟見下面「收案前：清掉 DEMO 資料、匯入真實名錄」。
既有帳號要重設密碼用 `manage_passwords.py`（見 `docs/backend-reference.md` §3.4）。

## 開發

**需要 Python 3.11 以上。** 測試用 `datetime.fromisoformat` 解析結尾是 `Z` 的時間，3.11 起才支援；正式站由根目錄 `Dockerfile` 的 `python:3.13-slim` 釘在 3.13，與 CI 相同。

環境以 [`uv`](https://docs.astral.sh/uv/) 管理，版本鎖在 `uv.lock`（進版控，CI 與本機一致）。

```bash
# 安裝 uv（見官方文件；或 pipx install uv）
cp .env.example .env        # 填入 DB_PASSWORD / DB_WRITE_PASSWORD / DB_ADMIN_PASSWORD / TEST_DB_NAME / SCORE_TICKET_KEY
uv sync --group dev         # 依 uv.lock 建 .venv 並裝好相依套件
uv run uvicorn main:app --reload --host 127.0.0.1 --port 5001
```

`DB_USER`、`DB_PASSWORD`、`DB_WRITE_USER`、`DB_WRITE_PASSWORD` 與 `SCORE_TICKET_KEY` 都是必填：
`main.py` 啟動時會檢查，缺任何一個（`SCORE_TICKET_KEY` 少於 32 個字元也算）後端就不啟動。
`SCORE_TICKET_KEY` 是成績票的簽章金鑰，本機自己產生一把即可，產生方式寫在 `.env.example`；
`DB_ADMIN_USER`、`DB_ADMIN_PASSWORD` 只有 `import_roster.py`、`manage_passwords.py` 用，網站不檢查。
部署時的規則見下面「資料庫帳號與權限」。

Windows PowerShell 相同，指令逐字照打即可。互動式文件（`/docs`）預設關閉，
在 `.env` 設 `API_DOCS=1` 後重啟，看 <http://127.0.0.1:5001/docs>。正式站不設這個變數。

相依套件只寫在 `pyproject.toml`、鎖在 `uv.lock`。改相依請改 `pyproject.toml`，再執行 `uv lock`。
本機、CI 與正式站都照 `uv.lock` 安裝：正式站用根目錄的 `Dockerfile` 建置，裡面跑
`uv sync --locked --no-dev`，`uv.lock` 和 `pyproject.toml` 對不上時建置直接失敗（#198）。相依寫的是 `fastapi`，不是
`fastapi[standard]`：那組額外套件（`fastapi` 指令列、`python-multipart`、`jinja2` 等）
本專案沒用到，之前也只裝在 CI 與本機、沒裝進正式環境（#132）。之後若要用表單上傳等功能，
把需要的套件直接加進 `pyproject.toml`。

## 測試

測試需要一個名稱以 `_test` 結尾的資料庫。`tests/conftest.py` 會拒絕在
其他資料庫上執行，以免清空正式資料。它照 [`schema.sql`](schema.sql) 建表（已存在的表不會改），
再用 `schema_diff.py` 比對；測試庫是舊的就停下並列出差異，對它執行 `migrations/` 裡還沒跑過的 SQL，
或刪掉重建。

```bash
uv run pytest -q
uv run ruff check        # lint，不改格式；規則見 pyproject.toml 的 [tool.ruff]
```

**不要並行執行測試。** 所有測試共用同一個測試資料庫，每個測試前後都會清空它。
整份測試結束後，若過程中有清空過，會自動用 `import_roster.py` 從 `tests/roster/` 匯入場域與老師、
再跑 `seed.py`，把假成績灌回 `TEST_DB_NAME`。KMU 吳老師的密碼會重設為 `test1234`。
沒有碰到資料庫的測試不會清空，也不會灌回。

未設定 `TEST_DB_NAME` 時，需要資料庫的測試會被跳過，純函式測試照常執行。
這時 `pytest` 仍顯示全部通過，所以送 PR 前請接上測試庫跑一次，或看 CI 的結果。

### 資料庫版本

正式庫（Railway 的 `mariadb` 服務）是 **MariaDB `13.0.2`**。服務的映像釘在 `mariadb:13.0.2`
（2026-12-19 起；之前是 `mariadb:latest`，重新部署就可能被升版，見「備份與還原」）。
測試庫請用同一版，例如起一個用完即丟的容器：

```bash
docker run -d --name alp-test-db -p 3306:3306 \
  -e MARIADB_ROOT_PASSWORD=<自訂密碼> -e MARIADB_DATABASE=AttentionLessonPlan_test \
  mariadb:13.0.2
```

再把 `.env` 的 `DB_USER` / `DB_PASSWORD` / `TEST_DB_NAME` 指向它。

### CI

[`.github/workflows/backend-tests.yml`](../.github/workflows/backend-tests.yml) 在每個 PR 與每次推到
`main` 時執行：起一個 `mariadb:13.0.2` service container，用 Python 3.13 依 `uv.lock`
安裝相依套件，然後跑整套 `pytest`（單一 job，不並行）。同一個 workflow 另有 `ruff` job 跑
`uv run ruff check`（只做 lint，不檢查格式），有任何問題就失敗。

- CI 有資料庫，所以**只要有測試被跳過，這個 job 就會失敗**，並列出被跳過的測試與原因。
- 通過、失敗、跳過的數量寫在該次執行的 Summary。
- CI 用 3.13；專案下限是 3.11（`pyproject.toml` 的 `requires-python`）。正式站的 Python 由根目錄 `Dockerfile`（`python:3.13-slim`）釘在 3.13。
- 正式庫升版時，workflow 的映像版本與上面這一節要一起改。

[`.github/workflows/dependency-audit.yml`](../.github/workflows/dependency-audit.yml) 每週一跑一次
`uv audit`（查 `uv.lock`）和根目錄 `package-lock.json` 的 `npm audit`，改到相依套件的 PR 也會跑（#142）。
查到已知弱點就失敗。本機要查時在 `backend/` 執行 `uv audit --locked`。

## 假資料（seed）

`seed.py` 灌一批可重現的假資料到測試庫，供本機開發／demo 看 API 與老師平台：3 校 × 6 生共 18 位學生，
約 2,350 場。資料照療程規則產生：

- **日程**：做一個月、休一個月、做一個月。做的月份每週一、三、五各一次，共 24 次
  （第 1–12 次是 2026-09-28～10-23，第 13–24 次是 2026-11-23～12-18）。
- **一次的內容**：5 款遊戲各玩一遍，每款 6 關、約 6 分鐘。約兩成分兩段玩
  （前 3 關一列 `stage` 3，後 3 關另一列 `stage` 6 且只有 3 個各關正確率），
  少數只玩了前 3 關。動物追擊令、賽道攔截、漂浮泡泡、勇闖迷宮約四分之一是雙人場，
  雙人場取代當次該款的單人場；指令出擊只有單人。
- **缺席**：每位學生約一成的次數沒來，那一次沒有任何紀錄。
- **趨勢**：場域的單人平均正確率從約 62% 緩升到約 72%，每次之間有起伏，休息一個月回來的
  第一週小退步再回升；反應時間縮短約一成。每 6 位學生裡 4 位進步、1 位持平、1 位略退。
- **欄位**：各關正確率、平均反應時間、總題數都有值；瞄準比與專注時間只有動物追擊令有；
  指令出擊不填總題數，與實際遊戲相同。

每位學生各用一組固定的亂數，重跑結果一致，名冊增減也不影響其他學生的成績。
數字都由 `seed.py` 開頭的常數決定。

```bash
uv run python seed.py --preview        # 不連資料庫，只印出每個訓練週的平均
uv run python seed.py                  # 灌 TEST_DB_NAME：清空學生與成績後重灌
uv run python seed.py --scores-only    # 只清成績，替資料庫裡現有的學生重灌；帳號、密碼不動
```

`seed.py` 只能用在測試庫：`TEST_DB_NAME` 不以 `_test` 結尾就拒絕執行，不讀 `DB_NAME`，
也不接受 `--prod`（#197 拿掉）。刪除與插入在同一個交易裡，中途失敗會整批退回。

## 測試庫登入帳號（`AttentionLessonPlan_test`）

本機前端接後端時，`.env` 的 `DB_NAME` 應指向 `AttentionLessonPlan_test`。
登入帳號是後端指派的 `S001`／`T001`，**不是**後台看到的 `G1_S01`。
`studentKey` = `年級_個案編號`（例如 `G1_S01`）；同一組個案編號在不同場域是不同學生。

學生由 `seed.py` 灌入，**18 位密碼都是 `test1234`**。下表的 `S001`～`S018` 是清空後重新編號的結果：
測試套件跑完灌回時會重設 `AUTO_INCREMENT`（需要 `ALTER` 權限）；直接對已有資料的庫再跑 `seed.py`，
帳號會從 `S019` 之後接著編。

| 登入帳號 | 密碼 | 場域 | 年級 | 個案 | 後台 studentKey |
|---|---|---|---|---|---|
| S001 | test1234 | KMU | G1 | S01 | G1_S01 |
| S002 | test1234 | KMU | G1 | S02 | G1_S02 |
| S003 | test1234 | KMU | G1 | S03 | G1_S03 |
| S004 | test1234 | KMU | G2 | S04 | G2_S04 |
| S005 | test1234 | KMU | G2 | S05 | G2_S05 |
| S006 | test1234 | KMU | G2 | S06 | G2_S06 |
| S007 | test1234 | NTHU-01 | G1 | S01 | G1_S01 |
| S008 | test1234 | NTHU-01 | G1 | S02 | G1_S02 |
| S009 | test1234 | NTHU-01 | G1 | S03 | G1_S03 |
| S010 | test1234 | NTHU-01 | G2 | S04 | G2_S04 |
| S011 | test1234 | NTHU-01 | G2 | S05 | G2_S05 |
| S012 | test1234 | NTHU-01 | G2 | S06 | G2_S06 |
| S013 | test1234 | NTHU-02 | G1 | S01 | G1_S01 |
| S014 | test1234 | NTHU-02 | G1 | S02 | G1_S02 |
| S015 | test1234 | NTHU-02 | G1 | S03 | G1_S03 |
| S016 | test1234 | NTHU-02 | G2 | S04 | G2_S04 |
| S017 | test1234 | NTHU-02 | G2 | S05 | G2_S05 |
| S018 | test1234 | NTHU-02 | G2 | S06 | G2_S06 |

老師由測試結束灌回時從 `tests/roster/teachers.csv` 匯入，帳號依 `teacher_id` 編成 `T001`…`T016`。
**KMU 吳老師** 重設為 `test1234`；其他老師若沒重設，密碼是匯入時產生的隨機字串（灌回時沒有印出來）。

| 登入帳號 | 密碼 | 場域 | 老師 |
|---|---|---|---|
| T001 | test1234 | KMU | 吳老師 |
| T002 | （未重設則為隨機密碼） | KMU | 林老師 |
| T003 | （未重設則為隨機密碼） | NTHU-01 | 王老師 |
| T004 | （未重設則為隨機密碼） | NTHU-01 | 陳老師 |
| T005 | （未重設則為隨機密碼） | NTHU-02 | 張老師 |
| T006 | （未重設則為隨機密碼） | NTHU-02 | 李老師 |
| T007 | （未重設則為隨機密碼） | NTHU-03 | 黃老師 |
| T008 | （未重設則為隨機密碼） | NTHU-03 | 劉老師 |
| T009 | （未重設則為隨機密碼） | NTHU-04 | 蔡老師 |
| T010 | （未重設則為隨機密碼） | NTHU-04 | 楊老師 |
| T011 | （未重設則為隨機密碼） | NTHU-05 | 許老師 |
| T012 | （未重設則為隨機密碼） | NTHU-05 | 鄭老師 |
| T013 | （未重設則為隨機密碼） | NTHU-06 | 謝老師 |
| T014 | （未重設則為隨機密碼） | NTHU-06 | 郭老師 |
| T015 | （未重設則為隨機密碼） | NTHU-07 | 洪老師 |
| T016 | （未重設則為隨機密碼） | NTHU-07 | 曾老師 |

KMU 老師登入後，`/api/me/students` 只會看到該場域學生（S001～S006）。
重設其他老師密碼：

```bash
.\.venv\Scripts\python.exe manage_passwords.py teacher KMU 林老師 --ask
```

`--ask` 會用不顯示的輸入問兩次新密碼，至少 8 個字；不加 `--ask` 就產生一組隨機密碼並印出一次。
密碼不能寫在指令參數裡（會留在 shell 歷史），舊的寫法會被拒絕。
（要改正式庫才加 `--prod`。測試庫不要加。）

## Railway 站登入帳號（`AttentionLessonPlan`）

Railway 專案 `WebGames` 的 `webgames` 服務同時提供前端與 API：
<https://webgames-production-a67122fc.up.railway.app/app/Home/index.html>。
它連的是同專案 `mariadb` 服務裡的 `AttentionLessonPlan`。**裡面全部是 demo 用的假資料，
正式收案前要清掉。** 清掉之後這個庫會放正式收案的資料，只有代號、不含姓名（2026-12-18 決定，清單見 #121）。

2026-12-16 建立。**密碼不寫在這個公開的 repo 裡**，請向專案管理者索取；忘記或要更換時用下面的
`manage_passwords.py` 重設。8 個場域各 6 位學生、2 位老師；
每個場域的前 3 位學生是 G1（個案 S01–S03），後 3 位是 G2（個案 S04–S06）。
老師登入後只看得到自己場域的 6 位學生。

| 場域 | 學生帳號 | 老師帳號 |
|---|---|---|
| KMU | S001–S006 | T001 吳老師、T002 林老師 |
| NTHU-01 | S007–S012 | T003 王老師、T004 陳老師 |
| NTHU-02 | S013–S018 | T005 張老師、T006 李老師 |
| NTHU-03 | S019–S024 | T007 黃老師、T008 劉老師 |
| NTHU-04 | S025–S030 | T009 蔡老師、T010 楊老師 |
| NTHU-05 | S031–S036 | T011 許老師、T012 鄭老師 |
| NTHU-06 | S037–S042 | T013 謝老師、T014 郭老師 |
| NTHU-07 | S043–S048 | T015 洪老師、T016 曾老師 |

假成績是以前用 `seed.py --prod --scores-only` 產生的，規則見上方「假資料（seed）」。
`seed.py` 已經拿掉 `--prod`（#197），不能再對這個庫灌假資料；收案前照下一節清掉 DEMO 資料。

要在這個庫重設密碼，用下面「在 Railway 執行名錄與密碼腳本」的 `roster_admin` 函式：

```bash
roster_admin manage_passwords.py teacher KMU 林老師
```

這樣會產生一組隨機密碼並印出一次，抄下來交給本人。

`manage_passwords.py` 與 `import_roster.py` 用管理帳號 `roster_admin` 連線（#234）。`webgames` 的變數裡沒有它，
直接 `railway ssh` 進容器執行會缺 `DB_ADMIN_USER`／`DB_ADMIN_PASSWORD`。

密碼只存 PBKDF2 雜湊，從資料庫或 Railway 後台都讀不回明碼，忘記只能重設。

這個庫建表時間較早，`CREATE TABLE IF NOT EXISTS` 不會幫舊表補欄位。改結構時要先手動備份、用 `root`
對 `AttentionLessonPlan` 與 `AttentionLessonPlan_test` 執行 [`migrations/`](migrations/) 的新遷移，
再用 [`schema_diff.py`](schema_diff.py) 確認兩個庫和 [`schema.sql`](schema.sql) 一致，最後才合併：
後端一部署就會讀寫新欄位，少了欄位時 `/report` 回 500、成績寫入失敗（前端留著稍後重送）。
步驟與指令見 [`docs/database-schema.md`](docs/database-schema.md)「改資料表結構」。

## 收案前：清掉 DEMO 資料、匯入真實名錄

正式庫 `AttentionLessonPlan` 現在全是 DEMO 假資料。收案前由維護者照下面的順序做一次（#121、#197）：
備份 → 清 DEMO → 編號歸零 → 匯入名錄 → 發密碼。這不是腳本，每一步看過結果再做下一步。
指令都在自己電腦的 Git Bash 執行；啟用 conda 時先 `unset SSL_CERT_FILE SSL_CERT_DIR`（理由見「備份與還原」）。

1. **準備名錄。** 照上面「名錄匯入」的格式準備 `schools.csv`、`teachers.csv`、`students.csv`，
   放在 repo 以外的資料夾：repo 是公開的，名錄和之後的密碼檔都不能進來。
2. **手動備份。** 後台 `mariadb` → Backups 做一份，名稱例如 `before-121-clear-demo-YYYY-MM-DD`；
   再照「匯出到 Railway 以外」匯出一份。
3. **清 DEMO、編號歸零（root）。** 刪掉全部 12 張表的資料。場域也刪，真實的場域由名錄匯入，
   顯示名稱不會被 DEMO 的佔位名稱卡住。再把學生和老師的編號歸零，新帳號才會從 `S001`、`T001` 開始。
   刪除在同一個交易裡：任何一句失敗，`mariadb` 就停下來，交易沒有提交，什麼都不刪。

   ```bash
   railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service mariadb -- \
     sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" AttentionLessonPlan' <<'SQL'
   START TRANSACTION;
   DELETE FROM dat_result;
   DELETE FROM dccs_result;
   DELETE FROM eft_result;
   DELETE FROM im_result;
   DELETE FROM tgame_result;
   DELETE FROM assessment_result;
   DELETE FROM login_session;
   DELETE FROM game_lock;
   DELETE FROM rejected_score;
   DELETE FROM student;
   DELETE FROM teacher;
   DELETE FROM school;
   COMMIT;
   ALTER TABLE student AUTO_INCREMENT = 1;
   ALTER TABLE teacher AUTO_INCREMENT = 1;
   SQL
   ```

   `AUTO_INCREMENT = 1` 會被 InnoDB 改成 `MAX(編號) + 1`，空表就從 1 開始。`game_writer` 沒有 `ALTER` 權限，
   所以這一步要用 root。跑完用「還原磁碟區」第 2 步的指令看筆數：`AttentionLessonPlan` 每張表都是 0，
   `AttentionLessonPlan_test` 不變。
4. **清掉素材平台上 DEMO 學生的素材。** 素材平台用學生帳號（`S001`……）查素材。編號歸零後，新的 `S001`
   會拿到 DEMO 那位 `S001` 的素材，所以匯入學生之前，先在素材平台（mdtsai456/AttentionLessonPlan）刪掉。
5. **匯入名錄（`webgames` 服務，`roster_admin`）。** 每個檔案先 `--dry-run` 看會新增什麼，再正式匯入。
   每次執行各自是一個交易：老師名錄有衝突時，已經匯入的場域會留著，改好老師名錄再跑即可，場域會被略過。

   先定義「在 Railway 執行名錄與密碼腳本」的 `roster_admin` 函式：

   ```bash
   cd ~/roster   # 放名錄的資料夾，不要在 repo 裡
   roster_admin import_roster.py schools --dry-run < schools.csv
   roster_admin import_roster.py schools < schools.csv
   roster_admin import_roster.py teachers --dry-run < teachers.csv
   roster_admin import_roster.py teachers < teachers.csv > "teachers-passwords-$(date +%Y%m%d-%H%M%S).csv"
   roster_admin import_roster.py students --dry-run < students.csv
   roster_admin import_roster.py students < students.csv > "students-passwords-$(date +%Y%m%d-%H%M%S).csv"
   ```

   - 新增幾筆、略過幾筆和衝突印在畫面上；帳密只進密碼檔。`railway ssh` 接著標準輸入時用 `ssh -T`，
     兩種輸出不會混在一起。打開密碼檔確認第一行是 `account,password,…`，筆數和畫面上的「新增 N 筆」一樣。
   - 檔名帶時間，重跑不會蓋掉上一次的密碼檔。失敗或沒有新帳號時檔案是空的，可以刪掉。
   - 密碼檔是明碼：只留在自己電腦，不要放進 repo、issue 或聊天訊息，發完就刪。`.gitignore` 已擋下
     `*passwords*.csv`，但還是不要存在 repo 裡。
   - 用 Excel 開要從「資料 → 從文字/CSV」選 UTF-8，直接點兩下開，老師姓名會變亂碼。
6. **發密碼。** 把帳號和密碼交給老師，學生的由老師轉交。匯入後每個帳號都是新建的、密碼是隨機的，
   沒有帳號還在用預設密碼。之後有人忘記密碼，用上面的 `manage_passwords.py` 重設；
   名錄有新增的人，照第 5 步再匯入一次，已有的列會略過，只印新帳號的密碼。

## 資料庫帳號與權限

依最小權限拆分帳號，不再到處用 root（決策與取捨見
[ADR-0001](../docs/adr/0001-least-privilege-db-accounts.md)）：

| 帳號 | 權限 | 綁定庫 | 用途 |
|---|---|---|---|
| `app_ro` | 整庫 `SELECT`（含 `login_session`：每次驗證 token 都要查） | 正式庫 | 網站的查詢。`webgames` 的 `DB_USER` |
| `game_writer` | 整庫 `SELECT`；`INSERT`、`UPDATE`、`DELETE` 只給 app 會寫的表與欄位（下表） | 正式庫 | 網站的寫入：成績、登入、心跳、遊戲鎖、被退回成績的回報。`webgames` 的 `DB_WRITE_USER` |
| `roster_admin` | 整庫 `SELECT`；`INSERT` 只有 `school`、`teacher`、`student`；`UPDATE` 只有 `teacher`、`student` 的 `account`、`password_hash`；`DELETE` 只有 `login_session` | 正式庫 | `import_roster.py`、`manage_passwords.py`（`DB_ADMIN_USER`，#234）。網站不用，`webgames` 的變數不放它 |
| `seeder` | `SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER` | **只** `_test` | 本機 `seed.py` 與測試套件 |
| `root` | 全權 | 全域 | 只人工維運：改表結構、建帳號 |

- 權限只寫在 [`db_grants.sql`](db_grants.sql)。`railway_db_accounts.sh` 照它授權；`tests/conftest.py` 在 CI
  照它建讀取、寫入、管理三個帳號，整套測試的 app 寫入與名錄、密碼腳本都用後兩個連線，少了哪個權限，
  用到的測試就失敗；[`tests/test_db_grants.py`](tests/test_db_grants.py) 再逐表、逐欄確認每個帳號能做的事
  剛好是用到的（多一欄、少一欄都會失敗）。
- MariaDB 的權限是全域、資料庫、資料表、欄位四層加起來的，上層給了下層收不回來。所以資料庫層只給 `SELECT`，
  `INSERT`、`UPDATE`、`DELETE` 都在表層或欄位層給（#195、#234）。之後新增的表或欄位三個帳號都只能讀。
  三個帳號都沒有 `CREATE`、`DROP`、`ALTER`：程式出錯時刪不掉表，也改不了表結構。
- 寫入帳號改不了名錄：老師與學生的帳號、密碼都動不了，寫入帳號的密碼外洩時，也不能把哪位老師的密碼換成
  已知的再登入（#234）。成績表刪不了（#195），學生身分、場次的開始時間與遊戲也改不了。
  擋不住的是第 6 關覆寫要改的成績欄位本身，被改壞只能靠備份救回。app 只在同一局的票送來較高關卡時覆寫（#235）；
  認同一局靠的開局票時間 `ticket_issued_at`，寫入帳號改不了。
- app 的寫入都在 `writes.py`，全部走寫入連線。寫入帳號在各表能做的事：

  | 表 | 寫入帳號 | 用在 |
  |---|---|---|
  | `assessment_result` | `INSERT`；`UPDATE` 只有 `end_time`、`received_at`、`clock_correction_seconds` | 送成績；第 6 關覆寫第 3 關的中途存檔時更新結束時間、收件時間與時鐘校正（`ticket_issued_at` 寫入後不改，#235） |
  | 五張 `*_result` | `INSERT`；`UPDATE` 只有成績欄位（`queries.py` 的 `CORE_STAT_COLUMNS`，加上該款的 `RESULT_EXTRA_COLUMNS`） | 送成績；第 6 關覆寫 |
  | `student`、`teacher` | 只能讀（`SELECT ... FOR UPDATE` 鎖住那一列，MariaDB 只要 `SELECT` 權限，`test_db_grants.py` 驗證過） | 送成績（`student`）與登入接手（兩張都會）先鎖住帳號那一列，同一個帳號的這些寫入一次只做一個（#192） |
  | `login_session` | `INSERT, DELETE`；`UPDATE` 只有 `expires_at` | 登入接手、heartbeat 延長、登出 |
  | `game_lock` | `INSERT, DELETE`；`UPDATE` 每一欄 | 遊戲鎖取得、心跳、釋放；登入時清掉舊鎖 |
  | `rejected_score` | `INSERT`；`UPDATE` 除了 `id` 每一欄 | 學生電腦回報被退回的成績；老師標記已處理 |
  | `school` | 只能讀 | |

  `game_lock`、`rejected_score` 用 `INSERT ... ON DUPLICATE KEY UPDATE`。MariaDB 要求 `INSERT` 列出的每一欄
  都有 `UPDATE` 權限，不只 `SET` 的那幾欄，所以這兩張表給的比真正會改的多（這兩張表沒有成績）。

- 改 `writes.py` 的寫入（新的 `UPDATE` 欄位、新的表、要刪資料的表），或改表結構加了 app 要寫的欄位時：
  `db_grants.sql` 與 `tests/test_db_grants.py` 的清單一起改，用 `--grants-only` 套用到兩個庫（見下面）。
  多給的權限要在合併**之前**套用：Railway 一更新 `main` 就部署，新程式寫到沒有權限的欄位會失敗（1142／1143）。
  收回的權限在新程式部署之後才套用。
- 網站用 `DB_USER=app_ro`（查詢）與 `DB_WRITE_USER=game_writer`（寫入），兩組密碼分開設定。
  App 啟動時檢查 `DB_USER`、`DB_PASSWORD`、`DB_WRITE_USER`、`DB_WRITE_PASSWORD`，缺少或空白就拒絕啟動；
  不需要也不讀 `DB_ADMIN_USER`、`DB_ADMIN_PASSWORD`。
- `import_roster.py`、`manage_passwords.py` 用 `DB_ADMIN_USER`／`DB_ADMIN_PASSWORD`。本機與測試庫的
  `.env` 可以把三組帳密都指向 `seeder`；正式庫不可使用 `seeder`。
- 成績開局票的簽章金鑰 `SCORE_TICKET_KEY` 也是必填：沒設或少於 32 個字元就拒絕啟動
  （[ADR-0008](../docs/adr/0008-score-ticket.md)）。每個部署各自產生一把，設在部署平台的環境變數，不要提交；
  換金鑰會讓還沒送出的成績被退回。每個部署都要設，含 Railway 的 `webgames` 與 `webgames-test`；
  新開的部署沒設就起不來。pytest 用 `tests/conftest.py` 的假金鑰，本機跑測試與 CI 不用另外設。
- Railway：`webgames` 服務用 `app_ro`／`game_writer` 連 `AttentionLessonPlan`；
  `webgames-test` 服務用 `wg_stage_reader`／`wg_stage_writer` 連 `AttentionLessonPlan_test`，
  權限和正式庫的一樣（同一份 `db_grants.sql`）。管理帳號是 `roster_admin`（正式庫）與 `wg_stage_admin`
  （測試庫），密碼放在 `mariadb` 服務的變數 `ROSTER_ADMIN_PASSWORD`、`STAGE_ADMIN_PASSWORD`：
  會讀這兩個變數的人本來就拿得到同一個服務的 root 密碼，網站的容器則拿不到。
- 帳號由 [`railway_db_accounts.sh`](railway_db_accounts.sh) 建立：在本機產生密碼，建帳號、授權，再寫進
  Railway 的變數，密碼不會出現在畫面上。Windows 用 Git Bash 執行：

  ```bash
  bash backend/railway_db_accounts.sh                 # 三個帳號都建立或輪換，跑完要重新部署 webgames
  bash backend/railway_db_accounts.sh --admin         # 只建立或輪換 roster_admin，不用部署
  bash backend/railway_db_accounts.sh --grants-only   # 只重新套用 db_grants.sql，不動密碼與變數
  ```

  `webgames-test` 的帳號用環境變數換掉預設值（不加參數時再加 `APP_SERVICE=webgames-test`）：

  ```bash
  DATABASE=AttentionLessonPlan_test READ_USER=wg_stage_reader WRITE_USER=wg_stage_writer \
    ADMIN_USER=wg_stage_admin ADMIN_VARIABLE=STAGE_ADMIN_PASSWORD \
    bash backend/railway_db_accounts.sh --grants-only
  ```

  `db_grants.sql` 先收回權限再授權，同一個連線裡接著執行，中間不到一秒；這一瞬間進來的請求會失敗，
  前端會重送。它一個帳號收回一次、管理帳號最先：管理帳號還沒建時第一句就失敗，什麼都不改。
  一句 `REVOKE` 同時列幾個帳號、其中一個不存在時，MariaDB 會回錯誤，卻照樣收回其他帳號的權限。

- 改表結構時，`railway ssh` 進 `mariadb` 容器用 root 執行：

  ```bash
  railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service mariadb
  mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" AttentionLessonPlan
  ```

- host 皆 `'%'`。Railway 的 `mariadb` 只開內網，沒有對外的連線方式。

### 在 Railway 執行名錄與密碼腳本

`import_roster.py`、`manage_passwords.py` 要在 `webgames` 的容器裡跑（那裡有程式、連得到內網的 `mariadb`），
但 `webgames` 的變數沒有管理帳號。下面的函式在自己電腦的 Git Bash 執行：從 `mariadb` 服務的變數讀出管理帳號的
密碼，當標準輸入的第一行送進容器，只給這一次的 `python3`。密碼不會出現在畫面、指令參數或 `webgames` 的變數裡。
啟用 conda 時先 `unset SSL_CERT_FILE SSL_CERT_DIR`（理由見「備份與還原」）。

```bash
roster_admin() {
  local project=4dd5ada5-d73e-4e52-ad1c-02b04945a52a password
  password=$(railway variable list -p "$project" -e production -s mariadb --kv | sed -n 's/^ROSTER_ADMIN_PASSWORD=//p')
  [ -n "$password" ] || { echo "讀不到 mariadb 的 ROSTER_ADMIN_PASSWORD（roster_admin 建了嗎？）" >&2; return 1; }
  # printf 是 bash 內建，密碼不會出現在程序清單。有導入檔案（名錄 CSV）時接在密碼後面。
  { printf '%s\n' "$password"; [ -t 0 ] || cat; } |
    railway ssh -p "$project" -e production -s webgames -- \
      sh -c "cd /app/backend && IFS= read -r DB_ADMIN_PASSWORD && export DB_ADMIN_USER=roster_admin DB_ADMIN_PASSWORD && exec python3 $* --prod"
}
roster_admin manage_passwords.py teacher KMU 林老師
roster_admin import_roster.py schools --dry-run < schools.csv
```

- 標準輸入接著密碼與名錄，`manage_passwords.py` 的 `--ask`（自己打密碼）在這裡不能用，用它產生的隨機密碼。
- 測試庫（`webgames-test`）換成 `-s webgames-test`、`STAGE_ADMIN_PASSWORD`、`DB_ADMIN_USER=wg_stage_admin`。
  `--prod` 讀的是容器的 `DB_NAME`，在 `webgames-test` 就是 `AttentionLessonPlan_test`。

### 第一次套用（#234）

#234 之前寫入帳號有整庫的 `INSERT, UPDATE`，`import_roster.py`、`manage_passwords.py` 也用它。
合併 #234 的 PR 之後，由維護者照順序做一次。指令都在自己電腦的 Git Bash、repo 根目錄執行：

1. **手動備份。** 後台 `mariadb` → Backups 做一份，名稱例如 `before-234-column-grants-2026-12-21`。
   一個磁碟區最多 10 份，已經滿了就先刪一份不再需要的**手動**備份（排程備份會自己過期，不要刪）。
2. **正式庫：建 `roster_admin`，套用新權限。** `--admin` 會建帳號、把密碼寫進 `mariadb` 的
   `ROSTER_ADMIN_PASSWORD`，再套用整份 `db_grants.sql`（`game_writer` 從這時起只能寫上面表裡的欄位）：

   ```bash
   bash backend/railway_db_accounts.sh --admin
   ```

   最後印出的權限表要看到：`game_writer` 資料庫層只有 `SELECT`；`assessment_result`、五張 `*_result`、
   `login_session`、`game_lock`、`rejected_score` 有 `INSERT`，`UPDATE(…)` 的欄位和上面的表相同；
   `roster_admin` 有 `school`、`teacher`、`student` 的 `INSERT`、兩個 `UPDATE(account,password_hash)`
   與 `login_session` 的 `DELETE`。
3. **確認網站與腳本。** 用一個 DEMO 學生帳號登入正式站玩完一款遊戲（成績寫入、遊戲鎖、heartbeat 都會走到），
   `webgames` 的日誌沒有「資料庫查詢失敗」。再確認管理帳號連得上（試跑，不寫入）：

   ```bash
   roster_admin import_roster.py schools --dry-run < backend/tests/roster/schools.csv
   ```

4. **測試庫（`webgames-test`）。** 先確認它部署的程式包含 #157（2026-12-19）：2026-12-18 的
   `codex/railway-assets-watch` 每次送成績都 `INSERT IGNORE INTO student`，新權限下會被拒絕（1142），
   `webgames-test` 就存不了成績。它改部署 `main` 之後再執行：

   ```bash
   DATABASE=AttentionLessonPlan_test READ_USER=wg_stage_reader WRITE_USER=wg_stage_writer \
     ADMIN_USER=wg_stage_admin ADMIN_VARIABLE=STAGE_ADMIN_PASSWORD \
     bash backend/railway_db_accounts.sh --admin
   ```

**退回**（新權限擋到網站的寫入時）：用 root 把 `game_writer` 改回 #234 之前的權限，網站馬上恢復；
`roster_admin` 留著不影響。之後補上 `db_grants.sql` 漏掉的權限，再重新套用。

```bash
railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service mariadb -- \
  sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" --batch' <<'SQL'
REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'game_writer'@'%';
GRANT SELECT, INSERT, UPDATE ON `AttentionLessonPlan`.* TO 'game_writer'@'%';
GRANT DELETE ON `AttentionLessonPlan`.`login_session` TO 'game_writer'@'%';
GRANT DELETE ON `AttentionLessonPlan`.`game_lock` TO 'game_writer'@'%';
SQL
```

## 備份與還原（Railway 正式庫）

成績沒辦法重做，誤刪或程式寫壞資料時要救得回來（#120）。資料在 `mariadb` 服務掛在
`/var/lib/mysql` 的磁碟區，有兩層備份：

| | 存在哪裡 | 保留多久 | 用在 |
|---|---|---|---|
| 磁碟區備份 | Railway，跟著磁碟區 | 排程：每日 6 天、每週 27 天、每月 89 天。手動備份不會過期（一個磁碟區最多 10 份） | 誤刪、寫壞資料：整顆磁碟區回到某一份備份的時間點 |
| 匯出檔（`mariadb-dump`） | Railway 以外，加密 | 自己保管 | Railway 專案或磁碟區不見了，或要保存超過 89 天 |

同一台 `mariadb` 也放 `webgames-test` 用的 `AttentionLessonPlan_test`。還原磁碟區時，兩個庫會一起回到備份當時的狀態。

下面的 `railway ssh` 要用 Git Bash 執行。終端機有啟用 conda 時，先 `unset SSL_CERT_FILE SSL_CERT_DIR`，
理由見 [`railway_db_accounts.sh`](railway_db_accounts.sh) 開頭的說明。

### 磁碟區備份

- 排程：每日、每週、每月三種都開著（2026-12-18 起），在 Railway 後台 `mariadb` → Backups 看得到。
- 手動備份：做有風險的維運（改表結構、清資料、灌資料、還原）之前先做一份，名稱寫上原因和日期，
  例如 `before-117-account-split-2026-12-19`。
- Railway 的時間點還原（PITR）只支援它自己的 MySQL／Postgres 映像，這個服務用不了，只能回到某一份備份。

### 還原磁碟區

2026-12-19 用 DEMO 資料演練過一次（紀錄在下面）。還原後，這份備份之後寫進去的資料都不會再讀到。

1. 先做一份手動備份，萬一還原錯了還回得來。
2. 記下各表筆數：

   ```bash
   railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service mariadb -- \
     sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" --table' <<'SQL'
   SET SESSION group_concat_max_len = 1000000;
   SELECT GROUP_CONCAT(CONCAT('SELECT ''', TABLE_SCHEMA, ''' AS db, ''', TABLE_NAME, ''' AS tbl, COUNT(*) AS n FROM `',
                              TABLE_SCHEMA, '`.`', TABLE_NAME, '`')
                       ORDER BY TABLE_SCHEMA, TABLE_NAME SEPARATOR ' UNION ALL ') INTO @q
     FROM information_schema.TABLES
    WHERE TABLE_SCHEMA IN ('AttentionLessonPlan', 'AttentionLessonPlan_test') AND TABLE_TYPE = 'BASE TABLE';
   PREPARE s FROM @q; EXECUTE s; DEALLOCATE PREPARE s;
   SQL
   ```

3. 後台 `mariadb` → Backups → 要還原的那一份 → Restore。Railway 會先把變更暫存起來：
   用備份建一顆新磁碟區掛到 `/var/lib/mysql`，舊磁碟區卸下但留在專案裡。
4. 看一下暫存的變更：只應該有換磁碟區，映像版本不能跟著變。確認後按 Deploy。
   `mariadb` 重新部署，停機十秒左右。`webgames` 每次請求都重新連線，不用重新部署。
5. 驗證：
   - `mariadb` 的 log 出現 `ready for connections`。log 裡有 InnoDB 的 `crash recovery` 是正常的，
     因為備份是運轉中資料庫的快照。
   - 再跑一次第 2 步，筆數和備份當時一樣。
   - 學生、老師都能登入，送得出一筆成績。
   - Backups 頁：新磁碟區帶著那份備份以前（含那份）的所有備份，ID 會換新；每日、每週、每月排程還在。
6. 有問題就退回：把舊磁碟區掛回 `/var/lib/mysql`、卸下新的，再 Deploy。

注意：

- **映像一定要釘版本。** 還原會重新部署 `mariadb`。映像寫 `mariadb:latest` 的話，會順便升到當下最新版。
  2026-12-19 演練時 `latest` 已經是 13.1.2，所以同一次部署把映像從 `latest` 改成 `mariadb:13.0.2`。
  要升級 MariaDB 時另外排一次，並一起改 CI 和上面的「資料庫版本」。
- **舊磁碟區先別急著刪。** 比還原的那份更新的備份不會複製到新磁碟區，只留在舊的上面。
  新磁碟區有了自己的排程備份、也匯出過一次之後再刪；刪之前先看舊磁碟區的 Backups 有沒有新磁碟區沒有的。

2026-12-19 演練紀錄：還原手動備份 `before-120-restore-drill-2026-12-19`（09:06 UTC），
同時把映像釘成 `mariadb:13.0.2`。按 Deploy 後 9 秒 `ready for connections`；兩個庫共 22 張表的筆數和還原前一致，
`AttentionLessonPlan` 11 張表 `CHECK TABLE` 都是 OK，`app_ro`、`game_writer`、`wg_stage_*` 的權限都在；
新磁碟區帶著原本全部 5 份備份，三種排程都在。舊磁碟區 `mariadb-volume` 沒有刪。

### 匯出到 Railway 以外

每批收案結束後匯出一次，存兩份：維護者的電腦一份，實驗室或學校的儲存空間一份。
匯出檔裡有老師姓名、密碼雜湊和全部成績，**不要放進 repo，也不要存沒加密的版本**。
下面的指令從 Railway 直接串流、壓縮、加密，硬碟上只會有加密後的檔案（Git Bash 內建 `gpg`）：

```bash
railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service mariadb -- \
  sh -c 'mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" --single-transaction --routines --triggers --events --hex-blob AttentionLessonPlan' \
  | gzip | gpg --symmetric --cipher-algo AES256 -o "AttentionLessonPlan-$(date +%Y%m%d-%H%M).sql.gz.gpg"
```

- `gpg` 會問兩次密語。密語不要和檔案放在一起，也不要寫進 repo 或 issue。
- `--single-transaction` 在一致的快照上匯出，不鎖表，網站不必停。
- 只匯出 `AttentionLessonPlan`。資料庫帳號（`app_ro`、`game_writer`、`roster_admin`）不在檔案裡，要重建時跑
  [`railway_db_accounts.sh`](railway_db_accounts.sh)。
- 確認檔案打得開、內容完整，最後一行應該是 `-- Dump completed on …`：

  ```bash
  gpg -d AttentionLessonPlan-YYYYMMDD-HHMM.sql.gz.gpg | gunzip | tail -n 1
  ```

- 2026-12-19 用 DEMO 資料試過：匯出約 2 MB、25 秒，壓縮加密後約 550 KB，解開後最後一行是
  `-- Dump completed`；11 張表都在，每張表的列數和資料庫一致。`railway ssh` 印的
  `Using SSH key …` 走 stderr，不會混進檔案。

### 從匯出檔還原（還沒演練）

匯出檔沒有 `CREATE DATABASE`／`USE`，每張表前面有 `DROP TABLE IF EXISTS`。匯進哪個庫由指令決定，
**直接匯進 `AttentionLessonPlan` 會蓋掉現有的表**。先匯進一個新庫，比對筆數，再決定怎麼用：

```bash
echo 'CREATE DATABASE AttentionLessonPlan_restore CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_ai_ci;' \
  | railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service mariadb -- \
      sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD"'
gpg -d AttentionLessonPlan-YYYYMMDD-HHMM.sql.gz.gpg | gunzip \
  | railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service mariadb -- \
      sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" AttentionLessonPlan_restore'
```

匯出檔第一行是 MariaDB 11 以後才認得的 `/*M!999999\- enable the sandbox mode */`，要用 `mariadb` 容器裡的
`mariadb` 匯入，不要用 MySQL 的 `mysql`。

## 素材平台的連線

動物追擊令、漂浮泡泡的學生素材放在素材平台（另一個 Railway 專案，原始碼 `mdtsai456/AttentionLessonPlan`）。
兩個服務互相呼叫，各用一把金鑰：

| 方向 | 端點 | 金鑰標頭 | WebGames 的環境變數 | 素材平台的環境變數 |
|---|---|---|---|---|
| WebGames → 素材平台 | `GET {ASSET_API_BASE}/api/students/{學生帳號}/assets`（`routers/assets.py`） | `X-API-Key` | `ASSET_API_BASE`、`ASSET_API_KEY` | 還沒檢查金鑰（見下面） |
| 素材平台 → WebGames | `POST /api/service/asset-login`（`routers/asset_service.py`） | `X-Asset-Service-Key` | `ASSET_SERVICE_KEY` | `WEBGAMES_API_BASE`、`ASSET_SERVICE_KEY`（同一個值） |

- `ASSET_API_KEY` 留空時不帶標頭，和以前一樣。兩把金鑰用不同的值，可以分開換。
- 素材平台的清單端點目前不檢查金鑰，學生帳號又是連號的（`S001`……），任何人都列得出每位學生的素材清單（#236）。
  要讓它開始檢查，照這個順序：
  1. 產生一把金鑰（`python -c "import secrets; print(secrets.token_urlsafe(48))"`），設在 `webgames` 服務的
     `ASSET_API_KEY`，重新部署。素材平台還不看這個標頭，照常回清單。
  2. 素材平台加上檢查、設同一個值，再部署。

  順序反過來，中間這段時間素材平台會拒絕 WebGames：遊戲改用內建圖片（`available` 是 `false`），
  日誌記「素材服務拒絕金鑰」。
- 清單裡的完整網址只收 `ASSET_API_BASE` 的主機（主機和 port 都要一樣，不管 `http`／`https`），
  其他主機的丟掉，日誌記一行「素材網址的主機 … 不是 ASSET_API_BASE 的主機」。所以素材平台的 `ASSET_BASE_URL`
  要留空（回相對路徑）或和 `ASSET_API_BASE` 同一個主機。素材平台把上傳當時的完整網址存在 `game.json`，
  換網域時舊圖的網址不會跟著變，要一起換。`ASSET_API_BASE` 是 `https` 時，`http` 的網址換成 `https` 再給瀏覽器。
- 圖片由學生的瀏覽器直接向素材平台載入。頁面的 Content-Security-Policy 只准 `ASSET_API_BASE` 這個來源的圖
  （`csp.py`），後端啟動時讀一次：改了 `ASSET_API_BASE` 要重新部署，不然新主機的圖會被瀏覽器擋下、改用內建圖片。

## 模組

每個檔案的職責見 [`docs/backend-reference.md`](docs/backend-reference.md) §3.1。
