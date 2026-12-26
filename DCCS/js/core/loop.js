// 固定時間步迴圈。邏輯一律以 FIXED_DT 推進，不隨螢幕更新率改變：按鍵時間是研究數據。
// MAX_FRAME_DT 限制返回前景時的單幀時間差。

import { CONFIG } from '../config.js';

/**
 * 開始迴圈，跑到離開頁面為止。update 回傳有沒有往前推進；render 收到這一格有沒有推進過，畫面沒變就不必重畫。
 * requestAnimationFrame 由 shared/game-runtime.js 在暫停時停住。
 */
export function startLoop({ update, render }) {
  let lastTime = null;
  let accumulator = 0;

  function frame(now) {
    accumulator += Math.min((now - (lastTime ?? now)) / 1000, CONFIG.MAX_FRAME_DT);
    lastTime = now;

    let advanced = false;
    while (accumulator >= CONFIG.FIXED_DT) {
      advanced = update(CONFIG.FIXED_DT) || advanced;
      accumulator -= CONFIG.FIXED_DT;
    }

    render(advanced);
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
