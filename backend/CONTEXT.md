# Context — 詞彙表

本檔是領域詞彙表,只放術語定義,不放實作細節。

## 核心術語

- **Student(學生)** — 唯一鍵是 `(grade, case_id, school)`。同一個 `grade_caseId`(例如 `G1_S03`)在不同 `school` 是**不同的學生**。
- **School(場域)** — 學生所屬的施測場域,是學生身分的一部分,不只是屬性。`school` 表把「散落在資料裡的 school 字串」正規化成一份清單(識別字串 + 顯示名稱),是這份字串的唯一真實來源。
- **Teacher(老師)** — 隸屬於**單一**場域。同場域的老師看得到該場域的**所有**學生(廠商定調,不做老師↔學生對應表)。以後端指派的帳號(`T001` 格式)加密碼登入,見 [ADR-0004](docs/adr/0004-teacher-student-password-login.md)。
- **參照資料(reference data)** — `school`、`teacher` 這種「由人工維護、量少、變動極慢」的資料。用 `seed_directory.py`「冪等補齊、絕不清空」;相對於 `seed.py` 灌的「假成績」是「先清空再灌」。
- **Session(場次)** — 一位學生某天玩某一個遊戲的一次紀錄,對應 `assessment_result` 一列,唯一鍵 `(grade, case_id, school, uuid)`。帶 `start_time`、`end_time`、`current_day`、`game_type`。
- **game_type(遊戲類型)** — 一場 Session 玩的是哪一個遊戲,取值為以下五種之一。
- **mode(模式)** — 一場 Session 是 `single`(單人版)或 `double`(雙人版)。存在 `assessment_result.mode`,預設 `single`;既有所有資料視為 `single`。DAT/DCCS/EFT/TGame 有雙人版,IM 只有單人版。
- **pair(雙人局)** — 一台裝置上兩個小孩一起玩的一場雙人遊戲,產生**兩筆** Session(各一位學生),兩筆共用同一個 **`pair_id`**(UUID 字串,由前端開局時產生(`shared/api.js` 的 `uuid()`),後端只存不生;`single` 時為 `NULL`)。
- **五款遊戲** — 每一款在專屬明細表有一列,以 `(grade, case_id, school, uuid)` 外鍵掛在 Session 底下:
  - **DCCS** → `dccs_result`
    - `correct_count`/`wrong_count`/`accuracy` 在新版本正式部署生效後以「題」為單位(一題兩道閥都對才算對),生效前以「判定次數」為單位。實際生效時間待正式部署時確認並補上,再以 `start_time` 區分。`question_count` 可輔助判別:完整一場(`duration` 360000)逐閥時期是 112、逐題之後是 56;NULL 是 2026-09-29 以前還沒有這個欄位的逐閥資料;中斷的場次不適用。部署初期瀏覽器可能仍快取舊版計分程式,分界附近以 `question_count` 為準。
  - **DAT** → `dat_result`
  - **EFT** → `eft_result`
  - **IM** → `im_result`
  - **TGame** → `tgame_result`

## 施測設計術語(mock data 用)

- **Round(梯次)** — 一段連續 4 週、每週 3 個施測日的施測期,共 12 個施測日。整個療程有兩個 Round:**Round A**(第一個月)與 **Round B**(第二個月),兩個月都在做訓練。B 在 A 結束後**休息約一個月**才開始。設計意圖:Round B 整體表現優於 Round A(多數學生進步、少數持平或略退,休息後第一週會稍微退步)。資料庫沒有 round 欄位;`current_day` 1～12 是 Round A,13～24 是 Round B。
- **施測日** — 一位學生某一天的整套施測,固定約 30 分鐘:5 款遊戲一款接一款各玩約 6 分鐘。同一施測日的 Session 共用同一個 `current_day` 值。一款遊戲一次玩完是 1 場 Session;分兩段玩是 2 場(前半 `stage` 3、後半 `stage` 6),所以一個施測日有 5～10 場。

## 環境術語

- **正式庫(production)** — `AttentionLessonPlan`,Railway `WebGames` 專案的 `mariadb` 服務。**現況:全部是 DEMO 假資料**(48 位學生、16 位老師的帳號,成績由 `seed.py --prod --scores-only` 產生),之後會放真實收案資料,收案前要清掉 DEMO 資料(見 issue #121)。不要跑不帶 `--scores-only` 的 `seed.py --prod`:它會清空全部學生帳號。真資料進來後 `--prod` 一律不能再用,#121 會把它拿掉。細節見 `README.md`「Railway 站登入帳號」。
- **測試庫(test DB)** — `AttentionLessonPlan_test`,名稱以 `_test` 結尾。測試套件每次跑會清空它;`tests/conftest.py` 拒絕在非 `_test` 庫上執行。

## 存取帳號(最小權限,見 [ADR-0001](docs/adr/0001-least-privilege-db-accounts.md))

- **`app_ro`** — 只 `SELECT`,綁正式庫。部署的 GET API 用它,也用它查 `login_session` 驗證 token。
- **`seeder`** — `SELECT/INSERT/UPDATE/DELETE/CREATE/ALTER`,**只**綁測試庫 `_test`。`seed.py`(預設)與測試套件用它。刻意不給正式庫,擋掉「測試帳號毀掉真資料」。
- **`root`** — 全權,只留人工維運:改表結構、建帳號。
- **`game_writer`** — 後端所有寫入用的帳號,正式庫整庫 `SELECT/INSERT/UPDATE/DELETE`,不能改表結構:成績(第 6 關會覆寫第 3 關的中途存檔)、登入與 heartbeat(`login_session`)、遊戲鎖(`game_lock`)。`manage_passwords.py`、`seed_directory.py` 也用它。完整權限表見 `README.md`「資料庫帳號與權限」。DB 帳密只放伺服器端,不上受試者機器。
