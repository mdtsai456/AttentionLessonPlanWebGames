-- 讀取、寫入、管理三個帳號的權限（ADR-0001、#195、#234）。用 root 執行。
--
-- railway_db_accounts.sh 與 tests/conftest.py 都讀這個檔：執行前把 @DATABASE@、@READ_USER@、@WRITE_USER@、
-- @ADMIN_USER@ 換成實際的庫名與帳號（正式庫 app_ro／game_writer／roster_admin，
-- 測試庫 wg_stage_reader／wg_stage_writer／wg_stage_admin）。三個帳號都要先建好，表也要先建好。
-- 可以重複執行：先收回全部權限再授權，結果都一樣。
--
-- MariaDB 的權限是全域、資料庫、資料表、欄位四層加起來的：上層給了，下層收不回來。
-- 所以資料庫層只給 SELECT，INSERT、UPDATE、DELETE 都在表層或欄位層一張一張給。
-- 之後新增的表三個帳號都只能讀；app 或腳本要寫才在這裡加，並重新套用到兩個庫
-- （backend/README.md「資料庫帳號與權限」）。tests/test_db_grants.py 列了每個帳號該有的權限，要一起改。

-- 一個帳號一句，管理帳號在最前面：一句列了不存在的帳號會回 1269，但同一句裡存在的帳號照樣被收回。
-- 管理帳號還沒建時第一句就失敗，mariadb --batch 停下，讀寫帳號的權限不受影響，網站照常運作。
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '@ADMIN_USER@'@'%';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '@READ_USER@'@'%';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '@WRITE_USER@'@'%';

-- 讀取帳號：網站的查詢。
GRANT SELECT ON `@DATABASE@`.* TO '@READ_USER@'@'%';

-- 寫入帳號：網站的寫入，全部在 writes.py。UPDATE 只給 app 會改的欄位（#234）：成績表的學生身分、
-- 場次的開始時間與遊戲都改不了；名錄（school、teacher、student）只能讀，帳號與密碼也就改不了。
-- 送成績與登入接手用 SELECT ... FOR UPDATE 鎖住 student、teacher 那一列，MariaDB 只要 SELECT 權限。
-- INSERT ... ON DUPLICATE KEY UPDATE 要對 INSERT 列出的每一欄都有 UPDATE 權限，不只 SET 的那幾欄
-- （MariaDB 的規則，沒有撞到既有的列也一樣），所以 game_lock、rejected_score 幾乎每一欄都要給。
GRANT SELECT ON `@DATABASE@`.* TO '@WRITE_USER@'@'%';

-- 送成績；第 6 關覆寫第 3 關的中途存檔（upgrade_session_stats）時更新結束時間與收件時間、時鐘校正。
-- 開局票時間（ticket_issued_at）寫入後不改：覆寫靠它認出是不是同一局的票（#235）。
GRANT INSERT, UPDATE (`end_time`, `received_at`, `clock_correction_seconds`)
  ON `@DATABASE@`.`assessment_result` TO '@WRITE_USER@'@'%';

-- 五張 *_result：第 6 關覆寫的是 queries.py 的 CORE_STAT_COLUMNS，加上該款的 RESULT_EXTRA_COLUMNS。
GRANT INSERT, UPDATE (`correct_count`, `wrong_count`, `accuracy`, `duration`, `stage`, `level_accuracy`,
                      `avg_reaction_ms`, `question_count`, `aim_ratio`, `focus_ms`,
                      `frameCorrectCount`, `frameWrongCount`, `categoryCorrectCount`, `categoryWrongCount`,
                      `modelCorrectCount`, `modelWrongCount`, `levelsPlayed`)
  ON `@DATABASE@`.`dccs_result` TO '@WRITE_USER@'@'%';
GRANT INSERT, UPDATE (`correct_count`, `wrong_count`, `accuracy`, `duration`, `stage`, `level_accuracy`,
                      `avg_reaction_ms`, `question_count`, `aim_ratio`, `focus_ms`, `assets_used`)
  ON `@DATABASE@`.`dat_result` TO '@WRITE_USER@'@'%';
GRANT INSERT, UPDATE (`correct_count`, `wrong_count`, `accuracy`, `duration`, `stage`, `level_accuracy`,
                      `avg_reaction_ms`, `question_count`, `aim_ratio`, `focus_ms`, `assets_used`)
  ON `@DATABASE@`.`eft_result` TO '@WRITE_USER@'@'%';
GRANT INSERT, UPDATE (`correct_count`, `wrong_count`, `accuracy`, `duration`, `stage`, `level_accuracy`,
                      `avg_reaction_ms`, `question_count`, `aim_ratio`, `focus_ms`)
  ON `@DATABASE@`.`im_result` TO '@WRITE_USER@'@'%';
GRANT INSERT, UPDATE (`correct_count`, `wrong_count`, `accuracy`, `duration`, `stage`, `level_accuracy`,
                      `avg_reaction_ms`, `question_count`, `aim_ratio`, `focus_ms`)
  ON `@DATABASE@`.`tgame_result` TO '@WRITE_USER@'@'%';

-- 登入接手（刪舊的、建新的）、heartbeat 延長到期時間、登出。
GRANT INSERT, DELETE, UPDATE (`expires_at`) ON `@DATABASE@`.`login_session` TO '@WRITE_USER@'@'%';

-- 遊戲鎖：取得（INSERT ... ON DUPLICATE KEY UPDATE，逾時就換持有者）、心跳、釋放；登入接手時清掉舊鎖。
-- 取得時 INSERT 列出全部 7 欄，所以每一欄都要有 UPDATE；真正會改的只有 lock_id、acquired_at、heartbeat_at。
GRANT INSERT, DELETE,
      UPDATE (`grade`, `case_id`, `school`, `game_id`, `lock_id`, `acquired_at`, `heartbeat_at`)
  ON `@DATABASE@`.`game_lock` TO '@WRITE_USER@'@'%';

-- 被退回的成績：回報（再回報時 INSERT ... ON DUPLICATE KEY UPDATE）、老師標記已處理。
-- 回報時 INSERT 列出 id、resolved_at、resolved_by 以外的每一欄，再加上 SET 的 resolved_at、resolved_by，
-- 所以除了 id 都要有 UPDATE；真正會改的只有 status、reason、stage、played_at、reported_at、resolved_at、resolved_by。
-- 這張表只記誰的哪一局被退回，沒有成績。
GRANT INSERT,
      UPDATE (`grade`, `case_id`, `school`, `game_type`, `mode`, `submission_id`, `current_day`, `stage`,
              `played_at`, `status`, `reason`, `reported_at`, `resolved_at`, `resolved_by`)
  ON `@DATABASE@`.`rejected_score` TO '@WRITE_USER@'@'%';

-- 管理帳號：import_roster.py 新增名錄、替新老師與新學生產生帳號；manage_passwords.py 重設密碼，
-- 同一個交易登出該帳號（刪 login_session）。網站不用它，webgames 服務的變數不放它的帳密（#234）。
GRANT SELECT ON `@DATABASE@`.* TO '@ADMIN_USER@'@'%';
GRANT INSERT ON `@DATABASE@`.`school` TO '@ADMIN_USER@'@'%';
GRANT INSERT, UPDATE (`account`, `password_hash`) ON `@DATABASE@`.`teacher` TO '@ADMIN_USER@'@'%';
GRANT INSERT, UPDATE (`account`, `password_hash`) ON `@DATABASE@`.`student` TO '@ADMIN_USER@'@'%';
GRANT DELETE ON `@DATABASE@`.`login_session` TO '@ADMIN_USER@'@'%';
