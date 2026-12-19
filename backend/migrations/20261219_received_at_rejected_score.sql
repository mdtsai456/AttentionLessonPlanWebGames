-- 2026-12-19：成績收件時間（#140）與被退回成績的回報（#139）。
--
-- 用 root 對 AttentionLessonPlan 與 AttentionLessonPlan_test 各執行一次，先建備份。
-- 上線順序與退回方式見 backend/docs/database-schema.md「2026-12-19：收件時間與被退回成績」。
-- 可以重複執行：欄位與表已經存在時不會再加。
-- 欄位與表的定義要和 backend/tests/schema.sql 相同（tests/test_migrations.py 會比對）。

ALTER TABLE `assessment_result`
  ADD COLUMN IF NOT EXISTS `received_at` datetime DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `clock_correction_seconds` int DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `ticket_issued_at` datetime DEFAULT NULL;

CREATE TABLE IF NOT EXISTS `rejected_score` (
  `id` int NOT NULL AUTO_INCREMENT,
  `grade` varchar(20) NOT NULL,
  `case_id` varchar(50) NOT NULL,
  `school` varchar(100) NOT NULL,
  `game_type` varchar(20) NOT NULL,
  `mode` enum('single','double') NOT NULL DEFAULT 'single',
  `submission_id` varchar(36) DEFAULT NULL,
  `current_day` int DEFAULT NULL,
  `stage` int DEFAULT NULL,
  `played_at` datetime DEFAULT NULL,
  `status` int DEFAULT NULL,
  `reason` varchar(255) DEFAULT NULL,
  `reported_at` datetime NOT NULL,
  `resolved_at` datetime DEFAULT NULL,
  `resolved_by` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_rejected_play` (`grade`, `case_id`, `school`, `game_type`, `submission_id`),
  KEY `idx_rejected_open` (`school`, `resolved_at`),
  CONSTRAINT `fk_rejected_student` FOREIGN KEY (`grade`, `case_id`, `school`)
    REFERENCES `student` (`grade`, `case_id`, `school`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
