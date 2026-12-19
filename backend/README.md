# AttentionLessonPlanTransferDataPlatform

注意力教案的遊戲資料中介 API。以 FastAPI 讀寫 MariaDB，接收 Unity 遊戲結果並供前端與研究用途查詢。

## 端點

完整清單（含帳密登入、驗證規則、錯誤碼）見 **[`docs/backend-reference.md`](docs/backend-reference.md)**——
一站式的 API + 資料庫結構總覽。這裡只列最常用的幾支：

| 方法 | 路徑 | 驗證 | 說明 |
|---|---|---|---|
| GET | `/health` | 公開 | 存活檢查 |
| POST | `/api/sessions` | 學生（本人；雙人另帶 `X-Partner-Authorization`） | 接收遊戲成績，成功後回傳 `sessionId`。要帶開局拿的成績票 `ticket`，沒有或不符回 `400`（見 [ADR-0008](docs/adr/0008-score-ticket.md)） |
| POST | `/api/sessions/ticket` | 學生 | 開一局時拿這一局的成績開局票 `{ticket}`（綁學生、遊戲、`submissionId`） |
| POST | `/api/auth/teacher/login` / `/api/auth/student/login` | 公開 | 帳密登入，回 `token`（見 `docs/adr/0004`） |
| POST | `/api/auth/student/pair-login` | 公開 | 雙人登入：兩位都通過才一起接手登入，任一位失敗都不動（見 [ADR-0005](docs/adr/0005-block-duplicate-login.md)） |
| GET | `/api/me/students` | 老師 | 登入中老師名下的學生概況 |
| POST | `/api/me/students/{studentKey}/unlock-login` | 老師 | 解除自己場域某位學生的登入鎖定，回 `{wasLocked}` |
| GET | `/api/students/{studentKey}/report` | 老師或學生 | ★主要端點：場次明細＋各遊戲彙總＋趨勢 |
| POST | `/api/auth/heartbeat` | 老師或學生 | 使用者仍在操作時延長登入，回 `{expiresAt, expiresIn}` |
| POST | `/api/game-lock/acquire` / `heartbeat` / `release` | 學生 | 同帳號同款遊戲擋掉第二個分頁同時玩（見 [ADR-0006](docs/adr/0006-game-lock.md)） |
| GET | `/api/analysis/{老師帳號}+02750963/records` | 通關碼（`X-Analysis-Key`） | 給外部分析平台：老師所屬場域全部學生的全部遊玩紀錄（見 [`docs/analysis-export.md`](docs/analysis-export.md)） |
| POST | `/api/service/asset-login` | 金鑰（`X-Asset-Service-Key`） | 給素材平台的伺服器核對老師帳號密碼，不建立登入（見 [ADR-0007](docs/adr/0007-asset-platform-teacher-login.md)） |

`studentKey` 的格式是 `grade_caseId`，例如 `G1_S03`。學生的唯一鍵是
`(grade, case_id, school)` —— 不同場域的 `G1_S03` 是不同的學生。

### 單人版／雙人版（mode）

DAT／DCCS／EFT／TGame 有「單人版」與「雙人版」（一台裝置兩個小孩），IM
永遠是 `single`。`assessment_result.mode` 記模式、`pair_id` 記同一雙人局的兩筆連結
（由前端產生，後端只存）。`/report` 與 `/sessions` 每筆回應帶 `mode`；
`summaryByGame`／`trends` 依 `(gameType, mode)` 分組（`single` 排在 `double` 前）。
設計見 [`docs/superpowers/specs/2026-09-08-single-vs-double-player-mode-design.md`](docs/superpowers/specs/2026-09-08-single-vs-double-player-mode-design.md)。

### 帳密登入 / 參照資料

老師與學生都要帳號＋密碼登入（2026-09-11 廠商改口，取代原本的選單式免密碼），
且老師只能查看自己場域的學生（後端強制擋，不只前端 UI 藏）。帳號是後端另外指派
的全域唯一字串（`T001`／`S001` 格式），不是老師姓名或 `studentKey`。完整規格見
[`docs/backend-reference.md`](docs/backend-reference.md) §1.2、決策脈絡見
[ADR-0004](docs/adr/0004-teacher-student-password-login.md)。

同一個帳號 15 分鐘內密碼錯 10 次，就暫停登入到最早那次失敗滿 15 分鐘（回 `429`，
`Retry-After` 標頭給秒數），期間密碼正確也一樣要等；登入成功會清掉紀錄。計數只放在
記憶體，以帳號計、不看 IP，服務重啟就歸零（`login_throttle.py`）。
同一個帳號的登入一次只處理一個，同時送來的錯誤密碼不能繞過次數限制；同時在驗證密碼的登入最多 4 個，
限制的是密碼雜湊吃掉的 CPU。
大量同時登入不會拖住其他 API（#148）：已鎖定的帳號一進來就回 `429`，不排隊；同時處理中的登入
（含排隊的）最多 16 個，超過的立刻回 `503`（`Retry-After: 3`），排隊超過 3 秒也回 `503`。所有端點共用
AnyIO 預設的 40 條工作執行緒，登入最多占 16 條，其餘留給成績、heartbeat 等請求。`503` 沒有核對密碼，
不算一次失敗。
所有請求的本文最多 64 KiB，超過回 `413`（`main.py` 的 `RequestSizeLimitMiddleware`）：uvicorn、Starlette
和 Railway 的轉送主機都不限制本文大小。實測成績本文約 1 KB，64 KiB 留了很大的餘裕；這個上限要一直遠大於
正常的成績本文，因為 `shared/score-outbox.js` 把 `413` 當成永久拒絕，成績會被移到 rejected、不再重送。
學生被鎖時，同場域的老師可以在老師平台解除；老師帳號被鎖只能等，或由維護者在 Railway 重啟後端服務
（計數只在記憶體，重啟會清掉所有帳號的紀錄）。帳號是連號的，知道格式的人每 15 分鐘送幾百個請求就能把
整份名單（所有學生和老師）一起鎖住；這是目前接受的取捨（#148），遇到時照上面的方式解除。
用 `manage_passwords.py` 換密碼時，會一併登出該帳號所有現有登入。

帳號最長 64 字、密碼最長 256 字，超過回 `422`。帳號只認英數字，含其他字元的一律當成帳號不存在
（資料庫比對不分重音，不擋的話換個長得像的寫法就能多猜一輪密碼）。

`school`、`teacher` 兩張表是**由人工維護、量少、變動極慢**的參照資料，用
`seed_directory.py` 冪等灌注（不像 `seed.py` 是「先清空再灌的假成績」），順便
幫還沒帳號的老師指派 `account` + 密碼並印出一次：

```bash
uv run python seed_directory.py          # → TEST_DB_NAME 的 _test 庫
uv run python seed_directory.py --prod   # → DB_NAME 的正式庫
```

它用寫入帳號（`DB_WRITE_USER`）連線。兩張表已存在時只寫資料，寫入帳號就夠；表不存在時要建表，
寫入帳號沒有 `CREATE` 權限，要把 `DB_WRITE_USER`／`DB_WRITE_PASSWORD` 換成 root 再跑。

單一老師/學生要重設密碼用 `manage_passwords.py`（見 `docs/backend-reference.md` §3.4）。

8 個場域字串（`school` 表主鍵）已定案（`KMU`、`NTHU-01`…`NTHU-07`，見
[`docs/school-directory.md`](docs/school-directory.md)）；顯示名稱與老師姓名仍是佔位，廠商給正式資料後
改 `seed_directory.py` 的常數、重跑即可。設計見
[`docs/superpowers/specs/2026-09-08-teacher-directory-login-design.md`](docs/superpowers/specs/2026-09-08-teacher-directory-login-design.md)
（**注意**：該文件的「無密碼」章節已被 ADR-0004 推翻，場域字串定案等其餘內容仍有效）。

## 開發

**需要 Python 3.11 以上。** 測試用 `datetime.fromisoformat` 解析結尾是 `Z` 的時間，3.11 起才支援；Railway 正式環境也是 3.11 以上。

環境以 [`uv`](https://docs.astral.sh/uv/) 管理，版本鎖在 `uv.lock`（進版控，CI 與本機一致）。

```bash
# 安裝 uv（見官方文件；或 pipx install uv）
cp .env.example .env        # 填入 DB_PASSWORD / DB_WRITE_PASSWORD / TEST_DB_NAME / SCORE_TICKET_KEY
uv sync --group dev         # 依 uv.lock 建 .venv 並裝好相依套件
uv run uvicorn main:app --reload --host 127.0.0.1 --port 5001
```

Windows PowerShell 相同，指令逐字照打即可。互動式文件（`/docs`）預設關閉，
在 `.env` 設 `API_DOCS=1` 後重啟，看 <http://127.0.0.1:5001/docs>。正式站不設這個變數。

`requirements.txt` / `requirements-dev.txt` 是 `uv export` 的產物。Railway 建置時照
`requirements.txt` 安裝，**不要手改**。改相依請改 `pyproject.toml`，再執行：

```bash
uv lock
uv export --no-hashes --no-emit-project --no-dev -o requirements.txt
uv export --no-hashes --no-emit-project --only-dev -o requirements-dev.txt
```

CI 會重新匯出並比對，檔案和 `uv.lock` 不一致就失敗。相依寫的是 `fastapi`，不是
`fastapi[standard]`：那組額外套件（`fastapi` 指令列、`python-multipart`、`jinja2` 等）
本專案沒用到，之前也只裝在 CI 與本機、沒裝進正式環境（#132）。之後若要用表單上傳等功能，
把需要的套件直接加進 `pyproject.toml`。

## 測試

測試需要一個名稱以 `_test` 結尾的資料庫。`tests/conftest.py` 會拒絕在
其他資料庫上執行，以免清空正式資料。

```bash
uv run pytest -q
```

**不要並行執行測試。** 所有測試共用同一個測試資料庫，每個測試前後都會清空它。
整份測試結束後，若過程中有清空過，會自動再跑 `seed_directory.py` 與 `seed.py`，
把場域、老師與假成績灌回 `TEST_DB_NAME`。KMU 吳老師的密碼會重設為 `test1234`。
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
安裝相依套件，然後跑整套 `pytest`（單一 job，不並行）。

- CI 有資料庫，所以**只要有測試被跳過，這個 job 就會失敗**，並列出被跳過的測試與原因。
- 通過、失敗、跳過的數量寫在該次執行的 Summary。
- CI 用 3.13；專案下限是 3.11（`pyproject.toml` 的 `requires-python`）。Railway 正式環境的 Python 是建置時用 apt 裝的 `python3`，沒有釘版本。
- 正式庫升版時，workflow 的映像版本與上面這一節要一起改。

[`.github/workflows/dependency-audit.yml`](../.github/workflows/dependency-audit.yml) 每週一跑一次
`uv audit`（查 `uv.lock`）和四個前端測試資料夾的 `npm audit`，改到相依套件的 PR 也會跑（#142）。
查到已知弱點就失敗。本機要查時在 `backend/` 執行 `uv audit --locked`。

## 假資料（seed）

`seed.py` 灌一批可重現的假資料，供本機開發／demo 看 API 與老師平台：3 校 × 6 生共 18 位學生，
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
uv run python seed.py                  # 灌 TEST_DB_NAME 的 _test 庫（需名字結尾 _test）：清空學生與成績後重灌
uv run python seed.py --scores-only    # 只清成績，替資料庫裡現有的學生重灌；帳號、密碼不動
```

`--prod` 才會改灌正式庫，且正式庫走 root 閘門（`seeder` 帳號無正式庫權限）：

```bash
DB_USER=root DB_PASSWORD='<root密碼>' uv run python seed.py --prod                 # 清空學生與成績後重灌
DB_USER=root DB_PASSWORD='<root密碼>' uv run python seed.py --prod --scores-only   # 保留帳號，只換成績
```

刪除與插入在同一個交易裡，中途失敗會整批退回。

**注意：一旦正式庫存有真實受試者資料，`--prod`（不論有沒有 `--scores-only`）都會刪掉真成績，應停用。**

## 測試庫登入帳號（`AttentionLessonPlan_test`）

本機前端接後端時，`.env` 的 `DB_NAME` 應指向 `AttentionLessonPlan_test`。
登入帳號是後端指派的 `S001`／`T001`，**不是**後台看到的 `G1_S01`。
`studentKey` = `年級_個案編號`（例如 `G1_S01`）；同一組個案編號在不同場域是不同學生。

學生由 `seed.py` 灌入，**18 位密碼都是 `test1234`**。下表的 `S001`～`S018` 是清空後重新編號的結果：
測試套件跑完灌回時會重設 `AUTO_INCREMENT`（需要 `ALTER` 權限）；直接對已有資料的庫再跑 `seed.py`，
帳號會從 `S019` 之後接著編。`seed_login_accounts.sql` 是另一份舊的匯入檔（個案編號 `S001` 格式），
跟這張表不同，不要拿它對照：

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

老師帳號由 `seed_directory.py` 依 `teacher_id` 編成 `T001`…`T016`。
本機已把 **KMU 吳老師** 重設為 `test1234`；其他老師若沒重設，密碼是灌資料時印出的隨機字串。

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
正式收案前要清掉。**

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

假成績由 `seed.py --prod --scores-only` 產生，規則見上方「假資料（seed）」。
學生與老師帳號是先前建立的，重灌成績時不動：

- 要換一批成績，在這個庫執行
  `DB_USER="$DB_WRITE_USER" DB_PASSWORD="$DB_WRITE_PASSWORD" python3 seed.py --prod --scores-only`。
  `seed.py` 用 `DB_USER` 連線，這個服務的 `DB_USER` 只能讀，所以要在前面換成寫入帳號。
  它替庫裡現有的 48 位學生重新產生成績，帳號、密碼、`student_id` 都保留。
- **不要**在這個庫跑不帶 `--scores-only` 的 `seed.py --prod`：它會清空全部學生，只留下預設的 18 位，
  學生帳號也不會從 `S001` 重新編號，因為 `student_id` 是 `AUTO_INCREMENT`。

要在這個庫執行腳本，用 Railway CLI 連進服務。容器裡的指令是 `python3`，程式在 `/app/backend`。
`railway ssh` 的 `--project` 只接受專案 ID，不接受名稱 `WebGames`：

```bash
railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service webgames
cd /app/backend
python3 manage_passwords.py teacher KMU 林老師 --prod
```

這樣會產生一組隨機密碼並印出一次，抄下來交給本人。要自己指定密碼時加 `--ask`。

`manage_passwords.py` 與 `seed_directory.py` 用寫入帳號（`DB_WRITE_USER`）連線，不用另外設定。

密碼只存 PBKDF2 雜湊，從資料庫或 Railway 後台都讀不回明碼，忘記只能重設。

這個庫建表時間較早，`CREATE TABLE IF NOT EXISTS` 不會幫舊表補欄位。2026-12-16 已手動幫
五張 `*_result` 補上 `level_accuracy` 等 5 欄（SQL 見
[`docs/database-schema.md`](docs/database-schema.md)）。日後 `tests/schema.sql` 再加欄位時，
這個庫要另外執行 `ALTER TABLE`，否則 `/report` 會回 500、選單頁顯示「進度讀取失敗」。

2026-12-19 起 `dat_result`、`eft_result` 多一欄 `assets_used`（每局看到的素材圖，#154）。
`/report` 不讀這一欄，但 `POST /api/sessions` 會寫：沒先加欄位就部署，動物追擊令和漂浮泡泡的成績
都會寫入失敗（500，前端留著稍後重送）。所以要先手動備份、用 `root` 對 `AttentionLessonPlan` 與
`AttentionLessonPlan_test` 加欄位，再合併（SQL 與步驟見
[`docs/database-schema.md`](docs/database-schema.md)「2026-12-19：`assets_used`」）。

同一天另外加了 `assessment_result` 的 `received_at`、`clock_correction_seconds`、`ticket_issued_at`
（後端收件時記下的時間，#140）與新表 `rejected_score`（被退回成績的回報，#139）。`POST /api/sessions`
每一筆都寫這三欄：沒先加就部署，**所有遊戲**的成績都會寫入失敗（500，前端留著稍後重送）。一樣先手動備份，
再用 `root` 對兩個庫執行 [`migrations/20261219_received_at_rejected_score.sql`](migrations/20261219_received_at_rejected_score.sql)，
確認後才合併（指令見 [`docs/database-schema.md`](docs/database-schema.md)「2026-12-19：收件時間與被退回成績」）。
之後改正式庫的結構，都在 `migrations/` 放一個可重複執行的 SQL 檔，`tests/test_migrations.py` 會比對它和
`tests/schema.sql`。

## 資料庫帳號與權限

依最小權限拆分帳號，不再到處用 root（決策與取捨見
[ADR-0001](docs/adr/0001-least-privilege-db-accounts.md)）：

| 帳號 | 權限 | 綁定庫 | 用途 |
|---|---|---|---|
| `app_ro` | `SELECT`（含 `login_session`：每次驗證 token 都要查） | 正式庫 | 部署的讀取 API。`.env`／部署平台的環境變數設它 |
| `game_writer` | `SELECT, INSERT, UPDATE, DELETE`（整庫） | 正式庫 | 部署的寫入：成績、登入、心跳、遊戲鎖。`manage_passwords.py`、`seed_directory.py` 也用它 |
| `seeder` | `SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER` | **只** `_test` | 本機 `seed.py`（預設）與測試套件 |
| `root` | 全權 | 全域 | 只人工維運：改表結構、建帳號 |

- `game_writer` 用整庫授權（`ON AttentionLessonPlan.*`），新增資料表不必補授權。它沒有
  `CREATE`、`DROP`、`ALTER`：app 出錯時刪不掉表，也改不了表結構。但它可以 `DELETE`，
  成績被整批刪掉只能靠備份救回。
- app 的寫入都在 `writes.py`，全部走寫入連線。用到的表：

  | 表 | 用到 | 用在 |
  |---|---|---|
  | `assessment_result`、五張 `*_result` | `SELECT, INSERT, UPDATE` | 送成績；第 6 關覆寫第 3 關的中途存檔 |
  | `login_session` | `SELECT, INSERT, UPDATE, DELETE` | 登入接手、heartbeat 延長、登出 |
  | `game_lock` | `SELECT, INSERT, UPDATE, DELETE` | 遊戲鎖取得、心跳、釋放；登入時清掉舊鎖 |
  | `rejected_score` | `SELECT, INSERT, UPDATE` | 學生電腦回報被退回的成績；老師標記已處理 |

- 線上 GET 使用 `DB_USER=app_ro`；寫入使用
  `DB_WRITE_USER=game_writer`。兩組密碼分開設定。
- 本機與測試庫可將 read/write credentials 都指向 `seeder`；正式庫不可使用
  `seeder`。
- App 啟動時會檢查 `DB_USER`、`DB_PASSWORD`、`DB_WRITE_USER`、
  `DB_WRITE_PASSWORD`，缺少或空白就拒絕啟動。
- 成績開局票的簽章金鑰 `SCORE_TICKET_KEY` 也是必填：沒設或少於 32 個字元就拒絕啟動
  （[ADR-0008](docs/adr/0008-score-ticket.md)）。每個部署各自產生一把，設在部署平台的環境變數，不要提交；
  換金鑰會讓還沒送出的成績被退回。Railway 的 `webgames` 與 `webgames-test` 部署到含這個功能的版本前都要先設好。
  pytest 用 `tests/conftest.py` 的假金鑰，本機與 CI 不用另外設。
- Railway：`webgames` 服務用 `app_ro`／`game_writer` 連 `AttentionLessonPlan`；
  `webgames-test` 服務用 `wg_stage_reader`（只有 `SELECT`）／`wg_stage_writer`
  （`SELECT, INSERT, UPDATE, DELETE`）連 `AttentionLessonPlan_test`。
- `app_ro`、`game_writer` 由 [`railway_db_accounts.sh`](railway_db_accounts.sh) 建立：在本機產生密碼，
  建帳號、授權，再寫進 `webgames` 的四個 `DB_*` 變數，密碼不會出現在畫面上。輪換密碼也是重跑它，
  跑完要馬上重新部署 `webgames`（腳本最後會印出指令）。Windows 用 Git Bash 執行：

  ```bash
  bash backend/railway_db_accounts.sh
  ```

- 改表結構時，`railway ssh` 進 `mariadb` 容器用 root 執行：

  ```bash
  railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service mariadb
  mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" AttentionLessonPlan
  ```

- host 皆 `'%'`。Railway 的 `mariadb` 只開內網，沒有對外的連線方式。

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
- 只匯出 `AttentionLessonPlan`。資料庫帳號（`app_ro`、`game_writer`）不在檔案裡，要重建時跑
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

## 模組

完整清單（含每個 router 掛哪些端點）見
[`docs/backend-reference.md`](docs/backend-reference.md) §3.1。

| 檔案 | 職責 |
|---|---|
| `main.py` | 建立 app、掛載 router、CORS、安全標頭（含 HSTS）、採用 `X-Forwarded-Proto` 的協定、`/` 與 `/health` |
| `db.py` | MariaDB 連線設定 |
| `auth.py` | 密碼雜湊、登入 token 產生（純函式） |
| `login_throttle.py` | 登入失敗次數限制（同帳號 15 分鐘內錯 10 次暫停登入） |
| `errors.py` | 共用的資料庫錯誤轉換（避免 router 間循環匯入） |
| `converters.py` | 純轉換工具 |
| `models.py` | Pydantic 回應模型 |
| `queries.py` | 讀取資料的 SQL |
| `writes.py` | 以單一 transaction 建立學生、場次、遊戲結果、登入 token |
| `routers/sessions.py` | 接收遊戲成績的 `POST /api/sessions`、拿成績開局票的 `POST /api/sessions/ticket`、`GET /api/games` |
| `score_ticket.py` | 成績開局票的簽發與驗證（HMAC，金鑰 `SCORE_TICKET_KEY`） |
| `routers/students.py` | `/api/students`、`/sessions`、`/report` 路由與組裝邏輯 |
| `routers/directory.py` | `/api/schools`、`/api/me/students`、`/api/teachers/...` |
| `routers/auth.py` | 登入／登出端點 |
| `routers/identity.py` | token 驗證與授權檢查（`Depends`） |
| `routers/game_lock.py` | `/api/game-lock/*`：同帳號兩個分頁不能同時玩同一款遊戲 |
| `routers/analysis.py` | `/api/analysis/*`：給外部分析平台的整批匯出，用通關碼驗證並留存取紀錄 |
| `routers/attention.py` | `/api/attention/me`：轉發手錶專心判定 |
| `routers/assets.py` | `/api/assets/me`：轉發學生素材清單（動物追擊令、漂浮泡泡） |
| `routers/rejected_scores.py` | `/api/sessions/rejections`（學生回報被退回的成績）、`/api/me/rejected-scores`（老師列出、標記已處理） |
| `seed.py` | 灌假資料到 `_test`（`--prod` 才碰正式庫）。獨立 dev 工具 |
| `seed_directory.py` | 冪等灌注 `school`／`teacher` 參照資料 + 指派帳密。獨立工具 |
| `manage_passwords.py` | 手動重設單一老師/學生密碼的 CLI |
