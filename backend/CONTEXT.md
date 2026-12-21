# Context — 詞彙表

本檔是領域詞彙表,只放術語定義,不放實作細節。

## 核心術語

- **Student(學生)** — 唯一鍵是 `(grade, case_id, school)`。同一個 `grade_caseId`(例如 `G1_S03`)在不同 `school` 是**不同的學生**。
- **School(場域)** — 學生所屬的施測場域,是學生身分的一部分,不只是屬性。`school` 表把「散落在資料裡的 school 字串」正規化成一份清單(識別字串 + 顯示名稱),是這份字串的唯一真實來源。
- **Teacher(老師)** — 隸屬於**單一**場域。同場域的老師看得到該場域的**所有**學生(廠商定調,不做老師↔學生對應表)。以後端指派的帳號(`T001` 格式)加密碼登入,見 [ADR-0004](../docs/adr/0004-teacher-student-password-login.md)。
- **名錄(roster)** — `school`、`teacher`、`student` 這種「由人工維護、量少、變動極慢」的資料。用 `import_roster.py` 從 CSV 匯入,「只新增、不更新、不刪除」,可以重跑;相對於 `seed.py` 灌的「假成績」是「先清空再灌」,而且只能用在測試庫。
- **Session(場次)** — 一位學生某天玩某一個遊戲的一次紀錄,對應 `assessment_result` 一列,唯一鍵 `(grade, case_id, school, uuid)`。帶 `start_time`、`end_time`、`current_day`、`game_type`。
- **game_type(遊戲類型)** — 一場 Session 玩的是哪一個遊戲,取值為以下五種之一。
- **mode(模式)** — 一場 Session 是 `single`(單人版)或 `double`(雙人版)。存在 `assessment_result.mode`,預設 `single`;既有所有資料視為 `single`。DAT/DCCS/EFT/TGame 有雙人版,IM 只有單人版。
- **pair(雙人局)** — 一台裝置上兩個小孩一起玩的一場雙人遊戲,產生**兩筆** Session(各一位學生),兩筆共用同一個 **`pair_id`**(UUID 字串;`single` 時為 `NULL`)。兩位玩家送成績時帶同一個 `submissionId`、互為對方的搭檔(`X-Partner-Authorization`,要同場域),後端用「場域+兩位學生+`submissionId`」推導 `pair_id`(UUID v5),前端不送(#196)。同一位學生同一個 `submissionId` 只有一列,所以一個 `pair_id` 每位學生最多一列。
- **五款遊戲** — 每一款在專屬明細表有一列,以 `(grade, case_id, school, uuid)` 外鍵掛在 Session 底下:
  - **DCCS** → `dccs_result`
    - `correct_count`/`wrong_count`/`accuracy` 以「題」為單位(一題兩道閥都對才算對);更早的版本以「判定次數」(逐閥)為單位。逐題計分的程式在 2026-10-07 13:30(台灣時間)合併進 main(PR #36),當時部署在 Zeabur,實際部署時間沒有紀錄。Railway 站 2026-12-16 才啟用,從一開始就是逐題計分,所以 Railway 上的 DCCS 資料都以「題」為單位,逐閥只出現在已退役的 Zeabur 資料。若要用到 Zeabur 時期的資料,以 `question_count` 判別:完整一場(2026-10-20 以前 `duration` 360000)逐閥時期是 112、逐題之後是 56;NULL 是 2026-09-29 以前還沒有這個欄位的逐閥資料;中斷的場次不適用。2026-12-20 查過:Railway 正式庫目前只有種子資料,無法從資料本身看出分界。
    - 細項(`frameCorrectCount`、`categoryWrongCount`…,三種規則各自的對錯數)以「閥」為單位,另有 `levelsPlayed`(玩過的關卡);2026-12-20(#195)起寫入,之前的場次是 NULL。
  - **DAT** → `dat_result`
  - **EFT** → `eft_result`
  - **IM** → `im_result`
  - **TGame** → `tgame_result`
- **成績票(score ticket)** — 學生開一局時後端簽發的票(`POST /api/sessions/ticket`),綁這位學生、這款遊戲與這一局的 `submissionId`;送成績(`POST /api/sessions`)時要帶著,沒有、不符或超過 30 天就退回(`400`),不寫入。證明「這一局是這位學生在遊戲頁開的」,不保證成績內容沒被改。後端用環境變數 `SCORE_TICKET_KEY` 簽章:沒設或少於 32 個字元後端不啟動,換金鑰會讓還沒送出的成績被退回。票裡的 `iat` 是簽發當下的伺服器時間(Unix 秒),寫成績時存成 `ticket_issued_at`。同一局的第 3 關與第 6 關共用同一張票;要用較高關卡覆寫已存的那一場時,票不能比已存的 `ticket_issued_at` 晚一小時以上簽發,否則回 `409`、不覆寫(#235):之後才為同一個 `submissionId` 重新拿的票蓋不掉已存的成績。平常開局時才拿票;裝置說斷線時,改用頁面載入時預拿的票(#175)。見 [ADR-0008](../docs/adr/0008-score-ticket.md)。
- **被退回的成績(rejected score)** — `POST /api/sessions` 回 400、409、422 等重送也不會成功的 4xx 的成績。成績本身只留在那台電腦;那台電腦在這位學生登入時回報摘要(`POST /api/sessions/rejections`),存進 **`rejected_score`** 表:誰、哪一款、第幾天、關卡、退回的狀態碼與原因,不存成績內容。同一位學生、同一款遊戲、同一個 `submissionId` 只留一列。老師在老師平台看自己場域還沒處理的回報,處理完標記已處理(`resolved_at`/`resolved_by`)。要補登成績,仍要在那台電腦下載 JSON。
- **`received_at`(收件時間)、`clock_correction_seconds`(時鐘校正)、`ticket_issued_at`(開局票時間)** — `assessment_result` 的三欄,後端寫成績時自己填,不收前端的值;2026-12-19(#140)之前寫入的場次是 NULL。`received_at` 是伺服器收到這筆成績的時間(UTC),第 6 關覆寫第 3 關時換成第 6 關的。`clock_correction_seconds` 是後端把裝置送來的起訖時間校正了幾秒(主要依成績裡裝置送出當下的時間 `sentAt` 算出裝置時鐘的偏差):正值往後移(裝置時鐘慢),負值往前移(裝置時鐘快),0 是沒校正;存的 `start_time`/`end_time` 已是校正後的值。`ticket_issued_at` 是成績票的 `iat`(UTC),也就是開局時的伺服器時間,寫入後不改(第 6 關覆寫時用它認同一局的票,#235);用預拿的票開的局,這個時間早於真正開局,只能當下限。這一局真正的起訖大致落在 `ticket_issued_at` 與 `received_at` 之間。三欄只在分析匯出回傳。
- **`assets_used`(素材紀錄)** — `dat_result`、`eft_result` 的一欄(2026-12-19,#154):動物追擊令與漂浮泡泡這一局學生實際看到的圖,JSON 字串。`shown` 是依出現順序、不重複的檔名(上傳的圖記檔名,內建圖片記 `builtin:` 加檔名),`fallback` 是整局改用內建圖片的原因,`failed` 是載不到而換成內建的上傳圖。只是分析用的附註:格式不對存 NULL,成績照收;API 與分析匯出目前都不回傳。格式見 `docs/database-schema.md`「欄位」。

## 施測設計術語(mock data 用)

- **Round(梯次)** — 一段連續 4 週、每週 3 個施測日的施測期,共 12 個施測日。整個療程有兩個 Round:**Round A**(第一個月)與 **Round B**(第二個月),兩個月都在做訓練。B 在 A 結束後**休息約一個月**才開始。設計意圖:Round B 整體表現優於 Round A(多數學生進步、少數持平或略退,休息後第一週會稍微退步)。資料庫沒有 round 欄位;`current_day` 1～12 是 Round A,13～24 是 Round B。
- **施測日** — 一位學生某一天的整套施測,固定約 30 分鐘:5 款遊戲一款接一款各玩約 6 分鐘。同一施測日的 Session 共用同一個 `current_day` 值。一款遊戲一次玩完是 1 場 Session;分兩段玩是 2 場(前半 `stage` 3、後半 `stage` 6),所以一個施測日有 5～10 場。

## 環境術語

- **正式庫(production)** — `AttentionLessonPlan`,Railway `WebGames` 專案的 `mariadb` 服務。**現況:全部是 DEMO 假資料**(48 位學生、16 位老師的帳號,成績是以前用 `seed.py --prod --scores-only` 產生的),之後會放真實收案資料(只有代號,不含姓名;2026-12-18 決定)。收案前用一次性的 root SQL 清掉 DEMO 資料、再用 `import_roster.py` 匯入真實名錄(issue #121、#197),步驟見 `README.md`「收案前：清掉 DEMO 資料、匯入真實名錄」。`seed.py` 已拿掉 `--prod`(#197),只能用在測試庫。
- **測試庫(test DB)** — `AttentionLessonPlan_test`,名稱以 `_test` 結尾。測試套件每次跑會清空它;`tests/conftest.py` 拒絕在非 `_test` 庫上執行。

## 存取帳號(最小權限,見 [ADR-0001](../docs/adr/0001-least-privilege-db-accounts.md))

- **`app_ro`** — 只 `SELECT`,綁正式庫。部署的 GET API 用它,也用它查 `login_session` 驗證 token。
- **`seeder`** — `SELECT/INSERT/UPDATE/DELETE/CREATE/ALTER`,**只**綁測試庫 `_test`。`seed.py`(預設)與測試套件用它。刻意不給正式庫,擋掉「測試帳號毀掉真資料」。
- **`root`** — 全權,只留人工維運:改表結構、建帳號。
- **`game_writer`** — 網站所有寫入用的帳號,正式庫整庫 `SELECT`,`INSERT`、`UPDATE` 只給 app 會寫的表與欄位,`DELETE` 只有 `login_session` 與 `game_lock`(成績刪不了,#195),不能改表結構:成績(第 6 關會覆寫第 3 關的中途存檔)、登入與 heartbeat(`login_session`)、遊戲鎖(`game_lock`)、被退回成績的回報(`rejected_score`)。名錄(`school`、`teacher`、`student`)只能讀,帳號與密碼改不了(#234)。完整權限表見 `README.md`「資料庫帳號與權限」。DB 帳密只放伺服器端,不上受試者機器。
- **`roster_admin`** — `import_roster.py`、`manage_passwords.py` 用的管理帳號(`DB_ADMIN_USER`,#234):新增名錄、改老師與學生的 `account`、`password_hash`,重設密碼時刪該帳號的 `login_session`。網站不用它,`webgames` 的變數不放它的帳密。
