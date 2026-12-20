-- 2026-12-20：刪掉真實遊玩從來不寫的舊欄位（#195）。
--
-- 用 root 對 AttentionLessonPlan 與 AttentionLessonPlan_test 各執行一次，先建備份。
-- 上線順序見 backend/docs/database-schema.md「2026-12-20：存 DCCS 細項、刪掉沒在用的欄位」。
-- 可以重複執行：欄位已經不在時不會出錯。
-- 刪掉的欄位不能再出現在 backend/tests/schema.sql（tests/test_migrations.py 會檢查）。
--
-- POST /api/sessions 只寫共同欄位（queries.CORE_STAT_COLUMNS）和各款的 RESULT_EXTRA_COLUMNS，
-- 下面這些從來沒寫過；只有 seed.py 的假資料填過 DAT_outOfTarget 與 IM 的 take／place／goto。
-- dccs_result 的 7 個細項欄位留著：#195 起後端會存。

ALTER TABLE `dat_result`
  DROP COLUMN IF EXISTS `DAT_avgReactionTime`,
  DROP COLUMN IF EXISTS `levelsPlayed`,
  DROP COLUMN IF EXISTS `DAT_outOfTarget`,
  DROP COLUMN IF EXISTS `DAT_wrongClickWhenShouldNot`,
  DROP COLUMN IF EXISTS `DAT_missedClickWhenShouldClick`,
  DROP COLUMN IF EXISTS `DAT_wrongMathAnswer`,
  DROP COLUMN IF EXISTS `DAT_wrongColorMatch`,
  DROP COLUMN IF EXISTS `DAT_wrongColorText`,
  DROP COLUMN IF EXISTS `DAT_correctClickWhenShouldNot`,
  DROP COLUMN IF EXISTS `DAT_correctClickWhenShouldClick`,
  DROP COLUMN IF EXISTS `DAT_correctMathAnswer`,
  DROP COLUMN IF EXISTS `DAT_correctColorMatch`,
  DROP COLUMN IF EXISTS `DAT_correctColorText`;

ALTER TABLE `eft_result`
  DROP COLUMN IF EXISTS `EFT_avgReactionTime`,
  DROP COLUMN IF EXISTS `levelsPlayed`,
  DROP COLUMN IF EXISTS `EFT_wrongDirectionCount`,
  DROP COLUMN IF EXISTS `EFT_wrongColorDistractionCount`,
  DROP COLUMN IF EXISTS `EFT_wrongDottedLineCount`,
  DROP COLUMN IF EXISTS `EFT_wrongMovingBubbleCount`,
  DROP COLUMN IF EXISTS `EFT_correctDirectionCount`,
  DROP COLUMN IF EXISTS `EFT_correctColorDistractionCount`,
  DROP COLUMN IF EXISTS `EFT_correctDottedLineCount`,
  DROP COLUMN IF EXISTS `EFT_correctMovingBubbleCount`;

ALTER TABLE `im_result`
  DROP COLUMN IF EXISTS `levelsPlayed`,
  DROP COLUMN IF EXISTS `take_played`,
  DROP COLUMN IF EXISTS `take_passed`,
  DROP COLUMN IF EXISTS `take_failed`,
  DROP COLUMN IF EXISTS `place_played`,
  DROP COLUMN IF EXISTS `place_passed`,
  DROP COLUMN IF EXISTS `place_failed`,
  DROP COLUMN IF EXISTS `goto_played`,
  DROP COLUMN IF EXISTS `goto_passed`,
  DROP COLUMN IF EXISTS `goto_failed`,
  DROP COLUMN IF EXISTS `IM_stages`;

ALTER TABLE `tgame_result`
  DROP COLUMN IF EXISTS `TGame_obstacleHitCount`;
