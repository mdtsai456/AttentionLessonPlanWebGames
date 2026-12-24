// 鍵盤與觸控輸入。每位玩家一份，各用自己的 bindings 與畫布。按一下轉一格（邊緣觸發）見 SPEC 1.2。

import { CONFIG } from '../config.js';
import { project } from '../render/projection.js';

// 兩排選項各佔畫布高度的哪一段（0 是最上面，1 是最下面）。只有點在這兩段裡才算，賽道、計分列等其他地方不算。
// 選項以 project() 的位置為中心畫（render/road.js），所以用同一個投影算，畫面怎麼調都對得上。
// 每一段是選項的高度，上下各放寬兩排間隙的一半：兩排在間隙正中間相接，中間沒有點了沒反應的縫，外側也有一樣的餘裕。
const ROWS = (() => {
  const unit = { x: 0, y: 0, w: 1, h: 1 };
  const upper = project(CONFIG.Z_VALVE_SHAPE, 0, unit);
  const lower = project(CONFIG.Z_VALVE_OBJECT, 0, unit);
  const upperBottom = upper.y + upper.size / 2;
  const lowerTop = lower.y - lower.size / 2;
  const slack = (lowerTop - upperBottom) / 2;
  return [
    { action: 'rotateShape', top: upper.y - upper.size / 2 - slack, bottom: upperBottom + slack },
    { action: 'rotateObject', top: lowerTop - slack, bottom: lower.y + lower.size / 2 + slack },
  ];
})();

/**
 * @param {Record<string, string[]>} bindings action → 按鍵（KeyboardEvent.code）
 * @param {HTMLElement} surface 這位玩家的畫布：點（或用滑鼠按）哪一排選項就轉哪一道閥，點在兩排以外不算
 */
export function createInput(bindings, surface) {
  const actionOf = new Map(
    Object.entries(bindings).flatMap(([action, codes]) => codes.map((code) => [code, action]))
  );
  // action 對應尚未處理的 keydown 次數。
  const presses = new Map();

  function press(action) {
    // 遊戲暫停中（例如確定離開後存檔）按的不記：'webgame:pause' 只清掉暫停前的，
    // 暫停中按的若照記，恢復後會一次補轉。
    if (window.WebGameRuntime.paused) return;
    presses.set(action, (presses.get(action) || 0) + 1);
  }

  window.addEventListener('keydown', (event) => {
    const action = actionOf.get(event.code);
    if (!action) return;
    event.preventDefault();
    // 長按只計算一次，不處理瀏覽器自動重複的 keydown。
    if (!event.repeat) press(action);
  });

  // 按下的當下就算（和 keydown 同一個時機），每根手指各算一次，兩位玩家可以同時點。
  surface.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return; // 滑鼠只認左鍵；觸控與筆的 button 也是 0
    const { top, height } = surface.getBoundingClientRect();
    const down = (event.clientY - top) / height;
    const row = ROWS.find((candidate) => down >= candidate.top && down < candidate.bottom);
    if (row) press(row.action);
  });

  function clear() {
    presses.clear();
  }

  // 離開或暫停遊戲時丟掉還沒套用的按鍵，避免返回後套用舊輸入。
  window.addEventListener('blur', clear);
  window.addEventListener('webgame:pause', clear);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clear();
  });

  return {
    clear,
    /** 取出並歸零 action 累積的按下次數。 */
    takePresses(action) {
      const count = presses.get(action) || 0;
      presses.delete(action);
      return count;
    },
  };
}
