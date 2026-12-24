-- 2026-12-24：login_session、game_lock 的三條外鍵補上 ON UPDATE CASCADE。
--
-- 用 root 對 AttentionLessonPlan 與 AttentionLessonPlan_test 各執行一次，先建備份。
-- 上線順序見 backend/docs/database-schema.md「2026-12-24：三條外鍵補 ON UPDATE CASCADE」。
-- 可以重複執行：每一句都先刪掉同名的外鍵再加回來，已經改過的庫再跑一次結果相同。
-- 外鍵的寫法要和 backend/schema.sql 一樣（tests/test_migrations.py 會檢查）。
--
-- 其他 9 條外鍵本來就有 ON UPDATE CASCADE。這三條沒有時，學生登入中或佔著遊戲鎖的期間，
-- 改他的年級、編號或所屬場域（場域改名會連帶改）整句會被擋下（錯誤 1451）；老師的編號也一樣。
-- 資料不變：登入中的人不會被登出，遊戲鎖還在。兩張表都很小，改的那一瞬間登入與搶鎖會等一下。
-- 先刪再加寫在同一句：兩個動作一起生效，中間不會有沒有外鍵的空檔。

ALTER TABLE `login_session`
  DROP FOREIGN KEY IF EXISTS `fk_login_session_teacher`,
  DROP FOREIGN KEY IF EXISTS `fk_login_session_student`,
  ADD CONSTRAINT `fk_login_session_teacher` FOREIGN KEY (`teacher_id`)
    REFERENCES `teacher` (`teacher_id`) ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT `fk_login_session_student` FOREIGN KEY (`grade`, `case_id`, `school`)
    REFERENCES `student` (`grade`, `case_id`, `school`) ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `game_lock`
  DROP FOREIGN KEY IF EXISTS `fk_game_lock_student`,
  ADD CONSTRAINT `fk_game_lock_student` FOREIGN KEY (`grade`, `case_id`, `school`)
    REFERENCES `student` (`grade`, `case_id`, `school`) ON DELETE CASCADE ON UPDATE CASCADE;
