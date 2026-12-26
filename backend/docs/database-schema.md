# 資料庫結構（中介平台 `AttentionLessonPlan`）

MariaDB。12 張表：3 張「參照 / 名冊」+ 1 張「登入憑證」+ 1 張「遊戲鎖」+
1 張「場次索引」+ 5 張「各遊戲細部成績」+ 1 張「被退回成績的回報」。

- 精確 DDL：[`schema.sql`](../schema.sql)，結構的唯一定義。正式庫不是照它重建，是執行
  [`migrations/`](../migrations/) 的 SQL 改的；兩邊是否一致用 [`schema_diff.py`](../schema_diff.py) 查。
  見下方「改資料表結構」。
- 2026-12-24：`login_session`、`game_lock` 的三條外鍵補上 `ON UPDATE CASCADE`，12 條外鍵現在都有。
  上線順序見下方「2026-12-24：三條外鍵補 `ON UPDATE CASCADE`」。
- 2026-11-13：新增 `game_lock`（同帳號兩個分頁不能同時玩同一款遊戲），**已在測試庫與正式庫建立**。
  見下方「2026-11-13：新增 `game_lock`」；決策脈絡見 [`adr/0006`](../../docs/adr/0006-game-lock.md)。
- API 層的濃縮總覽（含端點）：[`backend-reference.md`](backend-reference.md)
- 2026-12-20：`dccs_result` 的 7 個細項欄位開始寫入；其他四張 `*_result` 刪掉 35 個從來沒寫過的舊欄位（#195）。
  SQL 與上線順序見下方「2026-12-20：存 DCCS 細項、刪掉沒在用的欄位」。
- 2026-12-19：`assessment_result` 加 `received_at`、`clock_correction_seconds`、`ticket_issued_at`
  （後端收件時記下的時間，#140）；新增 `rejected_score`（被退回成績的回報，#139）。
  上線順序見下方「2026-12-19：收件時間與被退回成績」。
- 2026-12-19：`dat_result`、`eft_result` 各加 `assets_used`（每局看到的素材圖，#154）。
  上線順序見下方「2026-12-19：`assets_used`」。
- 2026-09-29：五張 `*_result` 各加 5 個共同欄位（`level_accuracy`、`avg_reaction_ms`、
  `question_count`、`aim_ratio`、`focus_ms`）。Railway 的庫到 2026-12-16 才補上。
  見下方「2026-09-29：五張 `*_result` 各加 5 欄」。
- 2026-09-11：`teacher`/`student` 各加 `account`（全域唯一登入帳號）/
  `password_hash`；`student` 另加代理鍵 `student_id`；新增 `login_session`
  （登入 token）。決策脈絡見 [`adr/0004`](../../docs/adr/0004-teacher-student-password-login.md)。
- 2026-09-09：`student.school` 加外鍵 `fk_student_school`（見 [`adr/0003`](../../docs/adr/0003-student-school-foreign-key.md)）。
- 2026-09-08：`assessment_result` 加 `mode` / `pair_id`（單雙人版）；新增 `school` / `teacher`（選單登入）。
  這三項的細節見最下方「較早的結構變更」。
- 2026-12-20：`pair_id` 改由後端推導（#196），欄位不變、沒有遷移。見 [`CONTEXT.md`](../CONTEXT.md) 的 pair。
- 2026-12-21：第 6 關覆寫第 3 關要用同一局的開局票（#235）。`ticket_issued_at` 寫入後不再改，原本是 NULL 的
  不再由第 6 關補上；寫入帳號收回這一欄的 `UPDATE`（[`README.md`](../README.md)「資料庫帳號與權限」）。欄位不變、沒有遷移。

---

## ER 圖

GitHub 會把下方 mermaid 自動畫成圖。要圖片檔給廠商，見最下方「給你（或廠商）在 DBeaver 自己產 ER 圖」。

```mermaid
erDiagram
    school            ||--o{ teacher           : "1 場域對 N 老師"
    school            ||--o{ student           : "1 場域對 N 學生"
    student           ||--o{ assessment_result : "1 學生對 N 場次"
    assessment_result ||--o| dat_result        : "game_type=DAT"
    assessment_result ||--o| dccs_result       : "game_type=DCCS"
    assessment_result ||--o| eft_result        : "game_type=EFT"
    assessment_result ||--o| im_result         : "game_type=IM"
    assessment_result ||--o| tgame_result      : "game_type=TGAME"
    teacher           ||--o{ login_session     : "老師登入的 token（0 或 1 筆）"
    student           ||--o{ login_session     : "學生登入的 token（0 或 1 筆）"
    student           ||--o{ game_lock         : "每款遊戲最多一個持有中的分頁"
    student           ||--o{ rejected_score    : "被退回成績的回報 2026-12"

    school {
        varchar school PK "場域代碼 KMU NTHU-01..07"
        varchar display_name "顯示名稱"
        int sort_order "下拉排序"
    }
    teacher {
        int teacher_id PK "自動編號"
        varchar name "老師姓名 UNIQUE(school,name)"
        varchar school FK "所屬場域"
        varchar password_hash "帳密登入 2026-09"
        varchar account "全域唯一登入帳號 T001 2026-09"
    }
    student {
        varchar grade PK "年級 例 G1"
        varchar case_id PK "個案編號 例 S03"
        varchar school PK "場域 FK 到 school"
        varchar password_hash "帳密登入 2026-09"
        int student_id "代理鍵 UNIQUE 2026-09"
        varchar account "全域唯一登入帳號 S001 2026-09"
    }
    login_session {
        varchar token PK "Bearer token 的 SHA-256，不存原值"
        varchar subject_type "teacher 或 student"
        int teacher_id FK "老師登入才填"
        varchar grade FK "學生登入才填 三欄一組"
        varchar case_id FK "學生登入才填"
        varchar school FK "學生登入才填"
        datetime expires_at "閒置 30 分鐘過期，最多 8 小時"
        datetime created_at "登入時間，8 小時上限由此起算"
    }
    assessment_result {
        varchar grade PK "FK 到 student"
        varchar case_id PK "FK 到 student"
        varchar school PK "FK 到 student"
        varchar uuid PK "場次 ID UUID"
        datetime start_time "開始"
        datetime end_time "結束 未完成為 NULL"
        varchar game_type "DAT DCCS EFT IM TGAME"
        enum mode "single 或 double 2026-09"
        varchar pair_id "雙人局連結 UUID 2026-09"
        int current_day "第幾個施測日"
        datetime received_at "伺服器收件時間 2026-12"
        int clock_correction_seconds "起訖校正秒數 2026-12"
        datetime ticket_issued_at "開局票簽發時間 2026-12"
    }
    game_lock {
        varchar grade PK "三欄一組 FK 到 student"
        varchar case_id PK "FK 到 student"
        varchar school PK "FK 到 student"
        varchar game_id PK "哪一款遊戲"
        varchar lock_id "持有鎖的分頁"
        datetime acquired_at "取得時間"
        datetime heartbeat_at "最後一次心跳 超過 30 秒可被接手"
    }
    rejected_score {
        int id PK "自動編號"
        varchar grade FK "三欄一組 FK 到 student"
        varchar case_id FK "FK 到 student"
        varchar school FK "FK 到 student"
        varchar game_type "遊戲"
        enum mode "single 或 double"
        varchar submission_id "同一局只留一列"
        int current_day "第幾個施測日"
        int stage "關卡"
        datetime played_at "結束時間 裝置時鐘"
        int status "退回的 HTTP 狀態碼"
        varchar reason "退回原因"
        datetime reported_at "回報時間 重新列出時更新"
        datetime resolved_at "老師標記已處理"
        int resolved_by "處理的 teacher_id"
    }
    dat_result {
        varchar pk_4cols PK "grade case_id school uuid  FK 到 assessment_result"
        int correct_count "共同 5 欄"
        int wrong_count "共同 5 欄"
        double accuracy "共同 5 欄"
        double duration "共同 5 欄（毫秒）"
        int stage "共同 5 欄"
        text assets_used "這一局看到的素材圖 2026-12"
    }
    dccs_result {
        varchar pk_4cols PK "FK 到 assessment_result"
        int core_5 "correct wrong accuracy duration stage"
        int dccs_detail "另有 7 個 DCCS 細項 2026-12 起寫入"
    }
    eft_result {
        varchar pk_4cols PK "FK 到 assessment_result"
        int core_5 "correct wrong accuracy duration stage"
        text assets_used "這一局看到的素材圖 2026-12"
    }
    im_result {
        varchar pk_4cols PK "FK 到 assessment_result"
        int core_5 "correct wrong accuracy duration stage"
    }
    tgame_result {
        varchar pk_4cols PK "FK 到 assessment_result"
        int core_5 "correct wrong accuracy duration stage"
    }
```

> 每張 `*_result` 的主鍵都是 `(grade, case_id, school, uuid)` 四欄複合，同時是指向
> `assessment_result` 的外鍵。上圖為了好讀把這 4 欄縮成一列表示。
>
> 圖上的「共同 5 欄」之後，五張表還各有 5 個可為 NULL 的共同欄位：`level_accuracy`、
> `avg_reaction_ms`、`question_count`、`aim_ratio`、`focus_ms`（2026-09-29 加入，圖上沒畫）。
> `dat_result`、`eft_result` 另有 `assets_used`（2026-12-19，#154）。
> `dccs_result` 另有 7 個 DCCS 細項（2026-12-20 起寫入，#195），見下方「2026-12-20：存 DCCS 細項、刪掉沒在用的欄位」。

---

## 欄位

每張表現在的完整欄位（定義以 [`schema.sql`](../schema.sql) 為準）。

### 參照資料（人工維護，量少）

**`school`** — 場域清單

| 欄位 | 型別 | 說明 |
|---|---|---|
| `school` PK | varchar(100) | 場域代碼，如 `KMU`、`NTHU-01` |
| `display_name` | varchar(100) | 顯示名稱 |
| `sort_order` | int | 下拉排序 |

**`teacher`** — 老師名錄

| 欄位 | 型別 | 說明 |
|---|---|---|
| `teacher_id` PK | int AUTO_INCREMENT | |
| `name` | varchar(50) | 老師姓名，`UNIQUE(school, name)`——只在場域內唯一 |
| `school` FK→`school` | varchar(100) | 所屬場域 |
| `password_hash` | varchar(255) | pbkdf2 雜湊，預設空字串（尚未指派） |
| `account` | varchar(20) NULL, UNIQUE | 登入帳號，全域唯一，格式 `T001`（見 [`backend-reference.md`](backend-reference.md) §1.2） |

**`student`** — 學生名冊

| 欄位 | 型別 | 說明 |
|---|---|---|
| `grade`,`case_id`,`school` PK | varchar | 複合主鍵；`(grade, case_id)` 每場域都會重複，故不能單獨當帳號 |
| `school` FK→`school` | varchar(100) | |
| `password_hash` | varchar(255) | 同上 |
| `student_id` | int AUTO_INCREMENT, UNIQUE | 純粹為登入帳號加的代理鍵，不影響原本複合主鍵/外鍵 |
| `account` | varchar(20) NULL, UNIQUE | 登入帳號，全域唯一，格式 `S001` |

### 登入憑證

**`login_session`** — 帳密登入後發的 token（故意不叫 `session`，避免跟下面的「遊戲場次」搞混）

| 欄位 | 型別 | 說明 |
|---|---|---|
| `token` PK | varchar(64) | `Authorization: Bearer` 帶的 token 的 SHA-256（hex 64 字元，`auth.token_digest`）。不存原本的 token |
| `subject_type` | enum('teacher','student') | |
| `teacher_id` FK→`teacher` | int NULL | 老師登入才填 |
| `grade`,`case_id`,`school` FK→`student` | varchar NULL | 學生登入才填 |
| `created_at`／`expires_at` | datetime | 閒置 30 分鐘過期（heartbeat 延長，最多到 `created_at` + 8 小時） |

**`game_lock`** — 同一位學生的同一款遊戲，同時只讓一個分頁玩（見 [ADR-0006](../../docs/adr/0006-game-lock.md)）

| 欄位 | 型別 | 說明 |
|---|---|---|
| `grade`,`case_id`,`school`,`game_id` PK | varchar | 前三欄 FK→`student`，`ON DELETE CASCADE` |
| `lock_id` | varchar(64) | 持有鎖的分頁 |
| `acquired_at`／`heartbeat_at` | datetime | 取得時間／最後一次心跳 |

### 遊戲資料

**`assessment_result`** — 場次索引（一場 = 一列）

| 欄位 | 型別 | 說明 |
|---|---|---|
| `grade`,`case_id`,`school`,`uuid` PK | varchar | 前三欄 FK→`student` |
| `start_time`／`end_time` | datetime | UTC；未結束時 `end_time` 為 NULL（API 回應是 `null`）。API 回傳的時間一律是 ISO 8601 UTC、結尾帶 `Z`（`converters.format_datetime`，#196） |
| `game_type` | varchar(20) | `DAT`／`DCCS`／`EFT`／`IM`／`TGAME` |
| `mode` | enum('single','double') | 預設 `single` |
| `pair_id` | varchar(36) NULL | 雙人局的兩筆共用；後端由「場域＋兩位學生＋`submissionId`」推導（`routers/sessions.py` 的 `derive_pair_id`，#196），僅分析匯出會回傳 |
| `current_day` | int | 第幾個施測日 |
| `received_at` | datetime NULL | 伺服器收到這筆成績的時間（UTC，#140）；第 6 關覆寫時更新。僅分析匯出回傳 |
| `clock_correction_seconds` | int NULL | 起訖時間校正了幾秒（正值往後移＝裝置時鐘慢）。裝置時鐘差到超出 INT 範圍（幾十年以上）時存上限或下限，成績照收。和 `received_at` 一起更新；第 6 關覆寫時是第 6 關那次的校正，`start_time` 沿用第 3 關的 |
| `ticket_issued_at` | datetime NULL | 成績票的簽發時間（UTC），即開局時的伺服器時間。裝置說斷線時開的局用頁面載入時預拿的票（#175），這個時間會早於真正開局，只能當下限。寫入後不改：第 6 關覆寫第 3 關時，新成績的票不能比它晚一小時以上簽發；它是 NULL 的列不能覆寫（#235） |

**`dat_result`／`dccs_result`／`eft_result`／`im_result`／`tgame_result`** — 各遊戲細部成績

五張表結構相同：核心 5 欄 + 5 個可為 NULL 的共同欄位。另外 `dccs_result` 有 DCCS 細項，`dat_result`／`eft_result` 有 `assets_used`：

| 共同欄位 | 型別 | 說明 |
|---|---|---|
| `grade`,`case_id`,`school`,`uuid` PK | varchar | FK→`assessment_result`，`ON DELETE CASCADE` |
| `correct_count`／`wrong_count` | int | |
| `accuracy` | double | 0–1 |
| `duration` | double | 毫秒 |
| `stage` | int | 打到第幾關（0–6） |
| `level_accuracy` | varchar(64) NULL | 每一關的正確率，逗號分隔；API 回成 `levelAccuracy` 陣列 |
| `avg_reaction_ms` | double NULL | 平均反應時間（毫秒）→ `avgReactionMs` |
| `question_count` | int NULL | 題數 → `questionCount`；指令出擊不送 |
| `aim_ratio` | double NULL | 動物追擊令的瞄準比例 → `aimRatio` |
| `focus_ms` | double NULL | 動物追擊令的準心重疊時間（毫秒）→ `focusMs` |

`dccs_result` 另有 7 個 DCCS 細項（2026-12-20 起寫入，#195）：`frameCorrectCount`、`frameWrongCount`、
`categoryCorrectCount`、`categoryWrongCount`、`modelCorrectCount`、`modelWrongCount`（外框、類別、型號三種規則
各自答對與答錯的閥數），以及 `levelsPlayed`（玩過的關卡，例如 `1,2,3`）。由 `POST /api/sessions` 裡加 `DCCS_`
前綴的同名 stat 寫入（`routers/sessions.py` 的 `dccs_detail_stats`）。目前 API 不回傳這些細項，只回上表的
核心 5 欄與 5 個共同欄位（見 `models.GameStats`）。其他遊戲原本的專屬欄位從來沒寫過，2026-12-20 刪掉了。

`dat_result`、`eft_result` 另有 `assets_used`（text NULL，2026-12-19 加入，#154）：這一局看到的素材圖，
JSON 字串，例如 `{"shown":["貓-20261218.png","builtin:dog.webp"],"fallback":null}`。`shown` 依出現順序、
不重複，上傳的圖記檔名，內建圖片記 `builtin:` 加檔名（2026-12-23 起是 `.webp`，之前的資料是 `.png`，圖相同）；`fallback` 是改用內建圖片的原因
（`asset-timeout`、`asset-unavailable`、`image-failed` 或 `null`）；`failed` 是載不到的上傳圖，空的不存。
由 `POST /api/sessions` 的 `data.assets` 驗證後寫入（`assets_used.py`），格式不對存 NULL：`shown`、`failed` 各最多 50 個、
每個最多 255 字，檔名編不出 UTF-8（半個 emoji）或整筆超過 text 欄位的 65,535 bytes 也算格式不對。API 與匯出目前都不回傳。

**`rejected_score`** — 被後端退回的成績的回報（2026-12-19 加入，#139）。不存成績內容

| 欄位 | 型別 | 說明 |
|---|---|---|
| `id` PK | int AUTO_INCREMENT | 老師標記已處理時用 |
| `grade`,`case_id`,`school` FK→`student` | varchar | 回報的學生（取自 token），`ON DELETE CASCADE` |
| `game_type` | varchar(20) | 存法同 `assessment_result.game_type`；認不得的照原字串，沒帶存 `未知` |
| `mode` | enum('single','double') | |
| `submission_id` | varchar(36) NULL | 和前三欄、`game_type` 一起 `UNIQUE`：同一局只留一列 |
| `current_day`／`stage`／`played_at` | int／int／datetime NULL | 被退回那筆的施測日、關卡、結束時間（`played_at` 是裝置時鐘，沒校正） |
| `status`／`reason` | int／varchar(255) NULL | 退回的 HTTP 狀態碼與原因（後端回的 `detail`） |
| `reported_at` | datetime | 伺服器收到回報的時間；再回報不動，只有處理過的那一列因較高的關卡重新列出時換成那一次的（#239） |
| `resolved_at`／`resolved_by` | datetime／int NULL | 老師標記已處理的時間與 `teacher_id` |

---

## 關係說明

| 關係 | 意義 |
|---|---|
| `school` → `teacher` | 一個場域有多位老師（目前每場域 2 位）。老師掛在不存在的場域 → 外鍵擋下 |
| `school` → `student` | 一個場域有多位學生。`student.school` 有外鍵 `fk_student_school` 指向 `school.school`（`ON UPDATE CASCADE`）—— 場域字串沒登記就插不進學生 |
| `student` → `assessment_result` | 一位學生有多場遊玩紀錄。學生唯一鍵是 `(grade, case_id, school)` 三欄複合 —— **不同場域的 `G1_S03` 是不同的學生** |
| `assessment_result` → 五張 `*_result` | 一場 = 一列 `assessment_result`（索引 + 共同欄位）+ 一列對應遊戲的細部表。`game_type` 決定掛哪張。刪 `assessment_result` 會連帶刪細部列（`ON DELETE CASCADE`） |
| `student` → `rejected_score` | 被後端退回的成績的回報（#139）：誰、哪一款、為什麼，不含成績內容。學生被刪會連帶刪掉（`ON DELETE CASCADE`） |
| `student` → `game_lock` | 同一位學生每款遊戲最多一列，記下正在玩的分頁（2026-11-13，見 [`adr/0006`](../../docs/adr/0006-game-lock.md)）。學生被刪會連帶刪掉（`ON DELETE CASCADE`），學生的主鍵改了會跟著改（`ON UPDATE CASCADE`） |
| `teacher`／`student` → `login_session` | 帳密登入後發的 token（2026-09）。一筆 `login_session` 只填其中一組外鍵（`teacher_id` 或 `grade`+`case_id`+`school`），另一組全 NULL——MySQL/MariaDB 的複合外鍵只要有一欄 NULL 就不檢查該筆，所以兩種登入共用一張表不用拆開。登出時刪掉那一筆；帳號被刪會連帶清掉 token（`ON DELETE CASCADE`），老師編號或學生的主鍵改了會跟著改（`ON UPDATE CASCADE`） |

> `school → teacher → student` 是「大到小」的階層，三者靠 `school` 字串（`KMU`、`NTHU-01`…`07`）串起來。
> 「某老師的學生」= 該老師 `teacher.school` 所對應的全部 `student`（同場域兩位老師看同一批）。
> 老師與學生之間**不需要**中介表：這層關係完全由兩邊的 `school` 值決定，可推導、無額外資訊。
> 若日後要「每位老師各帶一部分學生」，才需要 `student.teacher_id` 或 `teacher_student` 表。

---

## 改資料表結構

[`schema.sql`](../schema.sql) 是唯一的定義：測試庫、CI、`seed.py` 都照它建表。Railway 上的
`AttentionLessonPlan` 與 `AttentionLessonPlan_test` 早就建好了，`CREATE TABLE IF NOT EXISTS` 不會改已存在的表，
所以改結構要這樣做：

1. 改 `schema.sql`。
2. 在 [`migrations/`](../migrations/) 新增一個 SQL 檔，檔名以日期開頭（例如
   `20261219_received_at_rejected_score.sql`），把已上線的庫改成新的樣子。要可以重複執行
   （`ADD COLUMN IF NOT EXISTS`、`DROP COLUMN IF EXISTS`、`CREATE TABLE IF NOT EXISTS`）。
   - 改外鍵的規則：同一句 `ALTER TABLE` 先 `DROP FOREIGN KEY IF EXISTS` 再 `ADD CONSTRAINT` 同一條
     （例子是 `20261224_login_session_game_lock_on_update_cascade.sql`）。
   - PR 改了 `schema.sql` 的語句卻沒有新增遷移時，CI 的「改了 schema.sql 就要附遷移」會失敗；
     只改註解或空白不算。
   - `tests/test_migrations.py` 檢查遷移加的欄位、表與外鍵和 `schema.sql` 寫的相同，刪的欄位不在 `schema.sql`。
   - 新表有外鍵指向既有的表時，兩邊欄位的排序規則要相同。兩個庫的預設排序規則是 `utf8mb4_unicode_ci`，
     既有的表是 `utf8mb4_uca1400_ai_ci`；2026-11-13 建 `game_lock` 時因此明確寫了
     `COLLATE=utf8mb4_uca1400_ai_ci`。
3. 合併前（`main` 更新、測試通過後 Railway 就自動部署）：在 Railway 的 mariadb 服務手動建一份磁碟區備份
   （見 `README.md`「備份與還原」），再用 `root` 對兩個庫各執行一次遷移。在 repo 根目錄用 Git Bash
   （終端機有啟用 conda 時先 `unset SSL_CERT_FILE SSL_CERT_DIR`，見 `README.md`）：

   ```bash
   for db in AttentionLessonPlan AttentionLessonPlan_test; do
     railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service mariadb -- \
       sh -c "mariadb -uroot -p\"\$MARIADB_ROOT_PASSWORD\" $db" < backend/migrations/檔名.sql
   done
   ```

4. 用 `schema_diff.py` 確認兩個庫都和新的 `schema.sql` 一致（見下一段），再合併。
5. 新的表或欄位要讓 app 寫入時，寫入帳號的權限也要加：資料庫層只給 `SELECT`，新表、新欄位預設只能讀（#234）。
   改 `db_grants.sql` 與 `tests/test_db_grants.py`，合併前用 `railway_db_accounts.sh --grants-only` 套用到兩個庫，
   見 `README.md`「資料庫帳號與權限」。

本機的測試庫也是舊的表不會自己更新：`pytest` 建完表會先用 `schema_diff.py` 比對，不一致就停下並列出差異。
對它執行還沒跑過的遷移，或刪掉重建。

### 核對 Railway 的庫：`schema_diff.py`

[`schema_diff.py`](../schema_diff.py) 讀資料庫的 `information_schema`，和 `schema.sql` 比對資料表、
欄位（型別、可否 NULL、預設值、`AUTO_INCREMENT`）、主鍵與索引、外鍵，逐條印出不同的地方。
它只讀（`information_schema` 的 `SELECT` 與 `SHOW CREATE TABLE`），在唯讀交易裡執行，連線用讀取帳號 `DB_USER`。
外鍵讀 `SHOW CREATE TABLE`，因為只有 `SELECT` 權限的 `app_ro` 在 `information_schema` 的外鍵表裡什麼都看不到。
不比對欄位順序、字元集與排序規則（`schema.sql` 沒寫）和權限。每次套用遷移後對兩個庫各跑一次：

```bash
# 正式庫 AttentionLessonPlan：webgames 服務的讀取帳號 app_ro
railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service webgames -- \
  sh -c 'cd /app/backend && python3 schema_diff.py'
# 測試庫 AttentionLessonPlan_test：webgames-test 服務的讀取帳號 wg_stage_reader
railway ssh --project 4dd5ada5-d73e-4e52-ad1c-02b04945a52a --environment production --service webgames-test -- \
  sh -c 'cd /app/backend && python3 schema_diff.py'
```

`app_ro` 只能讀正式庫，所以測試庫要從 `webgames-test` 服務跑。一致時印「一致」，不一致時列出每一處並以
狀態碼 1 結束。

---

## 2026-12-24：三條外鍵補 `ON UPDATE CASCADE`

`login_session` 的 `fk_login_session_teacher`、`fk_login_session_student` 與 `game_lock` 的
`fk_game_lock_student` 原本只有 `ON DELETE CASCADE`，其他 9 條外鍵都有 `ON UPDATE CASCADE`。
少了它，學生登入中或佔著遊戲鎖的期間改他的年級、編號或所屬場域會被擋下（錯誤 1451）。場域改名
（`UPDATE school`）會經 `fk_student_school` 連帶改學生的主鍵，所以只要那個場域有一位學生還登入著，整句就失敗。
老師的編號 `teacher_id` 同理。補上後這些修改會連帶改到登入與遊戲鎖，登入中的人不會被登出。

只改外鍵的規則，欄位與資料都不變。遷移檔是
[`migrations/20261224_login_session_game_lock_on_update_cascade.sql`](../migrations/20261224_login_session_game_lock_on_update_cascade.sql)，
每張表一句 `ALTER TABLE`，先刪再加寫在同一句，中間沒有少了外鍵的空檔。

上線順序（程式不靠這個規則，先合併或先改資料庫都可以；改完之前 `schema_diff.py` 會列出這三條不同）：

1. 在 Railway 的 mariadb 服務手動建一份磁碟區備份（見 `README.md`「備份與還原」）。
2. 用 `root` 對 `AttentionLessonPlan` 與 `AttentionLessonPlan_test` 各執行一次遷移檔（可以重複執行），
   指令見上方「改資料表結構」。兩張表都很小，執行的那一瞬間登入與搶遊戲鎖會等一下。
3. 用 `schema_diff.py` 確認兩個庫都和 `schema.sql` 一致。

退回：把遷移檔裡的 ` ON UPDATE CASCADE` 拿掉再執行一次，就回到原本的規則；不需要還原備份。

## 2026-12-20：存 DCCS 細項、刪掉沒在用的欄位（#195）

**`dccs_result` 的細項開始寫入**：DCCS 前端一直有送，以前後端丟掉不存。不改表結構，欄位原本就在：

| 欄位 | 型別 | 說明 |
|---|---|---|
| `frameCorrectCount`／`frameWrongCount` | int | 外框閥答對／答錯幾次 |
| `categoryCorrectCount`／`categoryWrongCount` | int | 物件閥看類別的關卡（第 3、6 關）答對／答錯幾次 |
| `modelCorrectCount`／`modelWrongCount` | int | 物件閥看型號的關卡答對／答錯幾次 |
| `levelsPlayed` | varchar(255) | 玩過的關卡，由小到大逗號分隔，例如 `1,2,3` |

細項以「閥」為單位（一題兩道閥），`correct_count`／`wrong_count` 以「題」為單位，兩者不能直接比。
第 6 關覆寫第 3 關時細項換成第 6 關送的（整場累計）；第 6 關沒帶細項就保留第 3 關的。
這之前寫入的場次與沒送細項的成績（例如 Unity）是 NULL。API 與分析匯出目前都不回傳。

**刪掉 35 個舊欄位**：`dat_result` 13 個（`DAT_` 開頭的對錯分項、`DAT_avgReactionTime`、`levelsPlayed`）、
`eft_result` 10 個（`EFT_` 開頭的對錯分項、`EFT_avgReactionTime`、`levelsPlayed`）、`im_result` 11 個
（`take_`／`place_`／`goto_` 的 played／passed／failed、`IM_stages`、`levelsPlayed`）、`tgame_result` 1 個
（`TGame_obstacleHitCount`）。完整清單就是遷移檔
[`migrations/20261220_drop_unused_result_columns.sql`](../migrations/20261220_drop_unused_result_columns.sql)。
`POST /api/sessions` 從來不寫這些欄位，沒有端點讀，分析匯出也不帶；只有 `seed.py` 的假資料填過
`DAT_outOfTarget` 與 IM 的 `take_`／`place_`／`goto_`，所以示範資料和真實資料長得不一樣。

上線順序（先改資料庫再合併）：

1. 在 Railway 的 mariadb 服務手動建一份磁碟區備份（見 `README.md`「備份與還原」）。
2. 用 `root` 對 `AttentionLessonPlan` 與 `AttentionLessonPlan_test` 各執行一次遷移檔（可以重複執行），
   指令見上方「改資料表結構」。同一次也改寫入帳號的權限，見 `README.md`「資料庫帳號與權限」。
3. 用 `schema_diff.py` 確認兩個庫都和 `schema.sql` 一致，再合併。

舊版後端不寫這些欄位，刪掉後照常運作；舊版 `seed.py` 會寫 `DAT_outOfTarget` 與 IM 的欄位，刪掉後要用新版。
退回：程式可以直接退回舊版。被刪欄位裡的資料（只有假資料）要從第 1 步的備份還原才拿得回來。

## 2026-12-19：收件時間與被退回成績（#140、#139）

**`assessment_result` 加 3 欄（#140）**：後端寫入成績時填，不收前端傳來的值。這之前寫入的場次都是 NULL。

| 欄位 | 型別 | 說明 |
|---|---|---|
| `received_at` | datetime | 伺服器收到這筆成績的時間（UTC）。第 6 關覆寫第 3 關時換成第 6 關收到的時間；重送同一筆不動 |
| `clock_correction_seconds` | int | 起訖時間校正了幾秒：正值是往後移（裝置時鐘慢），負值是往前移（裝置時鐘快），0 是沒校正。和 `received_at` 一起更新；第 6 關覆寫時是第 6 關那次的校正（套在 `end_time`），`start_time` 沿用第 3 關的 |
| `ticket_issued_at` | datetime | 開局票的簽發時間（UTC），也就是開局時的伺服器時間（#147）。同一局都一樣，寫入後不改（#235 之前，原本是 NULL 時第 6 關會補上）。裝置說斷線時開的局用頁面載入時預拿的票（#175），這個時間會早於真正開局，只能當下限。 |

`received_at` 和 `ticket_issued_at` 都是伺服器時間，不受裝置影響：這一局真正的起訖大致落在兩者之間，
要查「這筆的起訖可不可信」時拿來對照。分析匯出（[`analysis-export.md`](analysis-export.md)）帶這三欄；
老師平台與學生的 `/report` 不帶。

**新表 `rejected_score`（#139）**：被後端退回（400、409、422 等）的成績只留在學生那台電腦。學生在那台電腦
登入時，前端回報「誰、哪一款、第幾天、關卡、退回的狀態碼與原因」，老師平台列出來，處理完標記已處理。
不存成績內容。精確欄位見 [`schema.sql`](../schema.sql)，端點見 [`backend-reference.md`](backend-reference.md) §1.3、§1.6。

上線順序（`main` 更新、測試通過後 Railway 就自動部署，新版後端寫成績時就要有這三欄，所以先改資料庫再合併）：

1. 在 Railway 的 mariadb 服務手動建一份磁碟區備份（見 `README.md`「備份與還原」）。
2. 用 `root` 對 `AttentionLessonPlan` 與 `AttentionLessonPlan_test` 各執行一次
   [`migrations/20261219_received_at_rejected_score.sql`](../migrations/20261219_received_at_rejected_score.sql)
   （`assessment_result` 加三欄、建 `rejected_score`；可以重複執行；指令見上方「改資料表結構」）。
   CI 會在測試庫上從舊的樣子跑兩次，確認結果和 `schema.sql` 一樣。

   `ALTER` 只在表尾加可為 NULL 的欄位，既有資料不變，舊版後端照常運作（它不寫這三欄）。
   `app_ro`／`game_writer` 的權限當時是整個資料庫（`railway_db_accounts.sh`），新表不用另外授權；#234 起逐表授權，新表要補。
3. 確認兩個庫都有這三欄與新表，再合併。

退回：新版後端在沒有這三欄時寫成績會失敗，所以要退回時先把程式退回舊版，再視需要刪欄位與表。

## 2026-12-19：`assets_used`（#154）

動物追擊令與漂浮泡泡每一局把學生實際看到的圖記下來，之後分析時才知道成績是在哪些圖片下打出來的
（老師上傳的素材或內建圖片，以及有沒有因為素材服務出錯而改用內建）。只加在 `dat_result`、`eft_result`：

| 欄位 | 型別 | 說明 |
|---|---|---|
| `assets_used` | text | JSON 字串，例如 `{"shown":["貓-20261218.png","builtin:dog.webp"],"fallback":null}`。格式見上方「欄位」的 `dat_result`／`eft_result`；舊資料、舊前端、格式不對都是 NULL |

上線順序（`main` 更新、測試通過後 Railway 就自動部署，新版後端寫入時就要有這個欄位，所以先加欄位再合併）：

1. 在 Railway 的 mariadb 服務手動建一份磁碟區備份（見 `README.md`「備份與還原」）。
2. 用 `root` 對 `AttentionLessonPlan` 與 `AttentionLessonPlan_test` 的 `dat_result`、`eft_result`
   各加 `assets_used`（定義見 [`schema.sql`](../schema.sql)；當時還沒有 `migrations/`，是手動執行的
   `ADD COLUMN IF NOT EXISTS`）。只在表尾加一個可為 NULL 的欄位，既有資料不變，舊版後端照常運作（它不寫這一欄）。
3. 確認兩個庫都有這一欄後再合併。

## 2026-09-29：五張 `*_result` 各加 5 欄

`dat_result`、`dccs_result`、`eft_result`、`im_result`、`tgame_result` 在 `stage` 後面各加
5 個可為 NULL 的欄位。`/report` 會讀這些欄位，`POST /api/sessions` 會寫入；少了任何一欄，
`/report` 會回 500（`Unknown column 'level_accuracy'`）。

| 欄位 | 型別 | 說明 |
|---|---|---|
| `level_accuracy` | varchar(64) | 第 1 關起每一關的正確率，逗號分隔，例如 `1.0000,0.5000` |
| `avg_reaction_ms` | double | 平均反應時間（毫秒） |
| `question_count` | int | 題數；指令出擊不送 |
| `aim_ratio` | double | 動物追擊令：準心瞄準時間 ÷ 有效遊戲時間 |
| `focus_ms` | double | 動物追擊令：準心與目標重疊的累計時間（毫秒） |

定義見 [`schema.sql`](../schema.sql)。Railway 的 `AttentionLessonPlan` 在 2026-12-16 才用
`ADD COLUMN IF NOT EXISTS ... AFTER stage` 對五張表補齊（當時還沒有 `migrations/`），既有資料不受影響。

## 2026-11-13：新增 `game_lock`

同一位學生在兩個分頁玩同一款遊戲時，只有先進入的那個分頁能繼續（見
[`adr/0006`](../../docs/adr/0006-game-lock.md)）。主鍵 `(grade, case_id, school, game_id)`：每位學生每款遊戲
最多一列；`lock_id` 是持有中分頁的隨機代碼，`heartbeat_at` 超過 30 秒沒更新就可被別的分頁接手。
學生被刪除時一併刪除（`ON DELETE CASCADE`）。

2026-11-13 已用 `root` 在 `AttentionLessonPlan_test` 與 `AttentionLessonPlan` 建表（定義見
[`schema.sql`](../schema.sql)；當時還沒有 `migrations/`）。兩個資料庫的預設排序規則是 `utf8mb4_unicode_ci`，
`student` 的欄位是 `utf8mb4_uca1400_ai_ci`，外鍵兩邊要一致，所以當時明確寫了
`COLLATE=utf8mb4_uca1400_ai_ci`。

---

## 2026-09-11：帳密登入加的結構

廠商改口，老師/學生都要帳號+密碼登入（原本是選單式免密碼），且老師只能查自己
場域的學生。決策脈絡見 [`adr/0004`](../../docs/adr/0004-teacher-student-password-login.md)。

### `teacher`／`student` 各加 `password_hash`、`account`

- `password_hash`：pbkdf2 雜湊過的密碼，`varchar(255) NOT NULL DEFAULT ''`。
- `account`：**全域唯一**的登入帳號（`varchar(20) DEFAULT NULL` + `UNIQUE`），跟
  `teacher.name`／`studentKey`（`grade_caseId`）是分開的兩回事——後兩者都只在
  單一 `school` 內唯一，撐不住登入表單「不選場域、單靠一個欄位查到唯一一人」的
  需求。`DEFAULT NULL` 而不是空字串：同時多筆還沒指派帳號時，`UNIQUE` 索引才不會
  因為「多個空字串重複」而炸掉。

### `student` 另加代理鍵 `student_id`

`(grade, case_id)` 每個場域都會重複（每場域都有 `G1_S01`），沒辦法單獨當全域唯一
的登入帳號來源，所以加一個 `student_id int AUTO_INCREMENT UNIQUE`，純粹拿來推導
`account`（格式 `S001`）。**不動**原本 `(grade, case_id, school)` 複合主鍵，
`assessment_result` 等表的外鍵完全不受影響。

### 新增 `login_session`

帳密登入後發的不透明 token，閒置 30 分鐘過期（heartbeat 延長，最多 8 小時）。`token` 欄只存 token 的
SHA-256（2026-12，#149），欄位型別不變。故意不叫 `session`——這系統的 `session`
已經是「遊戲場次」（`assessment_result`）的代稱，混在一起會搞混。詳細欄位見上面
ER 圖，關係見「關係說明」表。

---

## 較早的結構變更

### 2026-09-08：`assessment_result` 加兩欄

| 欄位 | 型別 | 說明 |
|---|---|---|
| `mode` | `enum('single','double')` NOT NULL DEFAULT `'single'` | 這場是單人版還是雙人版。既有資料自動變 `single`，不用回填 |
| `pair_id` | `varchar(36)` NULL | 雙人局的識別碼（當時由前端產生；2026-12-20 起由後端推導，#196）。同一局的兩位學生兩筆共用一個。`single` 時為 NULL。後端不拿它查詢，只在分析匯出回傳（`pairId`）；沒有索引，日後要用它查詢再加 |

五張遊戲結果表**完全不動**（廠商定調雙人版欄位與單人版一樣）。

### 2026-09-08：新增 `school`、`teacher`

做「場域 → 老師 → 學生 → 進度」的選單式登入（無密碼，廠商定調下拉選人）。
兩張都是「人工維護、量少、變動極慢」的參照資料，當時由 `seed_directory.py` 冪等灌注（2026-12-20 起改用 `import_roster.py` 匯入，見 `backend/README.md`「名錄匯入」）。

- `school.school` = 與 `student.school` 完全相同的字串。目前定案為 `KMU`、`NTHU-01`…`NTHU-07`
- 當時 `teacher` 沒有密碼欄位（不驗證）；2026-09-11 改成帳密登入，加了 `password_hash`、`account`（見上方）。
  `UNIQUE(school, name)` 防同場域重名

### 2026-09-09：`student.school` 加外鍵 `fk_student_school`

原本 `student.school` 只是一段自由字串，跟 `school` 表沒有資料庫層級的關聯，
所以 ER 圖上 `school` 與 `student` 之間沒有連線、打錯場域字串也不會報錯（那位學生
會從所有老師的清單裡消失）。2026-09-09 補上外鍵 `fk_student_school`（`ON UPDATE CASCADE`，定義見
[`schema.sql`](../schema.sql)；決策見 [`adr/0003`](../../docs/adr/0003-student-school-foreign-key.md)）。

影響：

- Unity POST `/api/sessions` 帶未登記的 `school` → 寫入被擋，回 **400「未知的場域（school 尚未登記）」**（原本會 500）。
  後來送成績改成要帶學生 token，`school` 跟 token 的場域不同會先回 403「成績身分與登入學生不符」，
  token 的場域一定已登記，所以這個 400 實際上碰不到。2026-12-19（#157）起寫成績也不再補建學生，
  外鍵擋下時改回 400「找不到這位學生，成績沒有存進系統」（見 ADR 0003 的補記）。
- 灌學生資料前，場域必須先存在（`seed.py` 已改成先冪等補上它用到的場域；
  測試輔助 `DbHelper.insert_student` 會自動 `ensure_school`）。
- 順帶替 `student.school` 建了索引，`fetch_students(school)` 不再全表掃描。

---

## 給你（或廠商）在 DBeaver 自己產 ER 圖

DBeaver Community 內建：

1. 左邊樹展開到 `AttentionLessonPlan`
2. 右鍵點 **Tables**（或該 database）→ **View Diagram**（檢視圖表）
3. 它會自動畫出所有表和外鍵連線
4. 右鍵圖 → **Save Diagram as → PNG / SVG** 可匯出成圖片給廠商

（空表不影響 ER 圖，結構照樣畫得出來。）
