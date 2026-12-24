// 鍵盤與觸控輸入。每位玩家一份，各用自己的 bindings 與畫布。按一下轉一格（邊緣觸發）見 SPEC 1.2。

/**
 * @param {Record<string, string[]>} bindings action → 按鍵（KeyboardEvent.code）
 * @param {HTMLElement} surface 這位玩家的畫布：點（或用滑鼠按）左半邊轉形狀閥、右半邊轉物件閥，和 ←、→ 同一邊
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
    const { left, width } = surface.getBoundingClientRect();
    press(event.clientX < left + width / 2 ? 'rotateShape' : 'rotateObject');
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
