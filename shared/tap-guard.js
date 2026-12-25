// 對話框的按鈕一按，畫面就收起來；手指連點兩下時，第二下會落在底下的遊戲上，變成一次沒看題目的作答。
// 規則只有一條：用指標按了一顆按鈕、按鈕跟著消失，接下來 300 毫秒內在同一個位置按下的那一下不算
// （看的是按下的時間：放開得晚，那一下的 click 也一起不算）。
// 過關、中場、離開確認與各遊戲的關卡提示都是這種按鈕，不必各自處理。鍵盤與別處的點擊不受影響；
// 緊接著跳出來的另一個對話框（例如確定離開後的「成績還沒存好」）是另一個要回答的問題，上面的按鈕照常。
(function () {
  const GUARD_MS = 300;
  const GUARD_RADIUS = 40; // 像素。連點的兩下不會剛好在同一點。
  // 剛收起來的那顆按鈕被按的位置與時間。不設計時器（遊戲暫停時計時器會停），每次點擊時看過了多久。
  let tap = null;
  // 被擋下的那一下還沒放開。手指按下時在時限內、放開（click）時可能已經過了：同一下的 click 要一起擋，不另外看時間。
  let held = false;

  function inGuard(event) {
    if (!tap || performance.now() - tap.at >= GUARD_MS) return false;
    if (Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > GUARD_RADIUS) return false;
    return !event.target.closest?.('[role="dialog"], [role="alertdialog"]');
  }

  function swallow(event) {
    // 鍵盤與輔助工具的 click（detail 是 0）一律放行：有些瀏覽器會給它按鈕中央的座標，看起來像落在同一個位置。
    if (event.type === 'click' && event.detail === 0) return;
    // 每一下從 pointerdown 開始，到它的 click 結束。
    if (event.type === 'pointerdown') held = inGuard(event);
    const blocked = held || inGuard(event);
    if (event.type === 'click') held = false;
    if (!blocked) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  }
  for (const type of ['pointerdown', 'mousedown', 'click']) window.addEventListener(type, swallow, true);

  // 事件冒泡到 window 時，按鈕自己的處理已經跑完：這時它不在畫面上了，就是「按下去就收起來」的按鈕。
  // event.detail 是 0 的 click 來自鍵盤或輔助工具，後面不會跟著第二下。
  window.addEventListener('click', (event) => {
    const button = event.detail > 0 && event.target.closest?.('button');
    if (button && !button.getClientRects().length) tap = { x: event.clientX, y: event.clientY, at: performance.now() };
  });
})();
