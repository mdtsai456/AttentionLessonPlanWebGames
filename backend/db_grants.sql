-- 讀取帳號與寫入帳號的權限（ADR-0001、#195）。用 root 執行。
--
-- railway_db_accounts.sh 與 tests/test_db_grants.py 都讀這個檔：執行前把 @DATABASE@、@READ_USER@、
-- @WRITE_USER@ 換成實際的庫名與帳號（正式庫 app_ro／game_writer，測試庫 wg_stage_reader／wg_stage_writer）。
-- 可以重複執行：先收回全部權限再授權，結果都一樣。
--
-- MariaDB 的權限是全域、資料庫、資料表三層加起來的：資料庫層給了 DELETE，表層就收不回來。
-- 所以寫入帳號在資料庫層只有 SELECT, INSERT, UPDATE，DELETE 只在表層給 app 會刪的兩張表
-- （登入接手與登出刪 login_session，遊戲鎖釋放刪 game_lock）。成績表（assessment_result、
-- 五張 *_result、rejected_score）與其他表都刪不了；之後新增的表也一樣，要刪才另外授權。

REVOKE ALL PRIVILEGES, GRANT OPTION FROM '@READ_USER@'@'%', '@WRITE_USER@'@'%';
GRANT SELECT ON `@DATABASE@`.* TO '@READ_USER@'@'%';
GRANT SELECT, INSERT, UPDATE ON `@DATABASE@`.* TO '@WRITE_USER@'@'%';
GRANT DELETE ON `@DATABASE@`.`login_session` TO '@WRITE_USER@'@'%';
GRANT DELETE ON `@DATABASE@`.`game_lock` TO '@WRITE_USER@'@'%';
