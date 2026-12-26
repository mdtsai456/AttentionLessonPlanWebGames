// 遊戲常數。投影、閥門位置與速度的數值和由來見 SPEC 第 2 節。
export const CONFIG = Object.freeze({
  // 投影設定只影響畫面，不影響成績。
  VANISHING_Y: 0.385,
  BASE_Y: 1.04,
  ROAD_CX: 0.5,
  ROAD_HALF_W: 0.344,
  CAM_DEPTH: 10.5,
  SPRITE_BASE: 0.205,
  // 僅供目標物使用。閥門選項維持線性透視。
  TARGET_PERSPECTIVE: 0.6,
  // 賽道。Z_SPAWN、TARGET_SPEED 決定每題長度（38 ÷ 7 ≈ 5.4 秒），會改變每關題數與成績。
  Z_SPAWN: 38.0,
  Z_VALVE_SHAPE: 12.0,
  Z_VALVE_OBJECT: 4.0,
  TARGET_SPEED: 7.0,
  // 閥
  ROT_SEC_PER_SLOT: 0.30,
  SLOT_LANE_SPACING: 1.3,
  SLOT_RENDER_LIMIT: 4.0,
  // 場次
  // Track 依關卡數平均分配場次時間：360／6 = 60 秒。
  SESSION_SECONDS: 360,
  // 回饋
  TICK_FEEDBACK_SECONDS: 0.6,
  // 迴圈
  FIXED_DT: 1 / 60,
  MAX_FRAME_DT: 0.25,
});
