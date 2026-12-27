// 動物追擊令、漂浮泡泡的一位玩家共用的畫面操作。

/** 依 data-ui 的名稱找元素。畫面上的元素整局不換，查過一次就留著：每一格都要用。 */
export function createUi(root) {
  const elements = new Map();
  return (name) => {
    if (!elements.has(name)) elements.set(name, root.querySelector(`[data-ui="${name}"]`));
    return elements.get(name);
  };
}

/** 顯示或收起結果畫面。開著時，後面的方向與作答按鈕不能用 Tab 選到。 */
export function showResults(results, shown) {
  results.hidden = !shown;
  for (const other of results.parentElement.children) other.inert = shown && other !== results;
}

/**
 * 按下就作答，和鍵盤（keydown）同一個時機：等放開（click）才算的話，觸控與滑鼠的反應時間會多出按住的那一段，
 * 雙人同時按時第二根手指也不會有 click。不是指標按出來的 click（輔助工具，detail 是 0）照常作答。
 */
export function onPress(button, answer) {
  button.addEventListener('pointerdown', (event) => { if (event.button === 0) answer(); });
  button.addEventListener('click', (event) => { if (event.detail === 0) answer(); });
}
