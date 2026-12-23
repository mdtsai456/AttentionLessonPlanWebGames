// 鍵盤輸入。每位玩家一份，各用自己的 bindings。按一下轉一格（邊緣觸發）見 SPEC 1.2。

/** @param {Record<string, string[]>} bindings action → 按鍵（KeyboardEvent.code） */
export function createInput(bindings) {
  const actionOf = new Map(
    Object.entries(bindings).flatMap(([action, codes]) => codes.map((code) => [code, action]))
  );
  // action 對應尚未處理的 keydown 次數。
  const presses = new Map();

  window.addEventListener('keydown', (event) => {
    const action = actionOf.get(event.code);
    if (!action) return;
    event.preventDefault();
    // 長按只計算一次，不處理瀏覽器自動重複的 keydown。
    // 遊戲暫停中（例如確定離開後存檔）的按鍵不記：'webgame:pause' 只清掉暫停前的，
    // 暫停中按的若照記，恢復後會一次補轉。
    if (event.repeat || window.WebGameRuntime.paused) return;
    presses.set(action, (presses.get(action) || 0) + 1);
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
