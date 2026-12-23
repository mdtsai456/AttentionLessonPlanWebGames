/**
 * 視窗太窄時擋住遊玩，放大後按「繼續」才恢復。
 * onBlock()：視窗變窄時呼叫，暫停成功（或已經暫停）回 true；沒有關卡在進行時回 false，不擋。
 * onResume()：按「繼續」時呼叫，真的恢復了回 true。onLeave()：按「離開」。
 */
export function createViewportGuard({ minWidth, minHeight, landscape = false, onBlock, onResume, onLeave }) {
  const overlay = document.createElement("section");
  overlay.className = "tgame-pause";
  overlay.hidden = true;
  overlay.tabIndex = -1;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "遊戲暫停");
  overlay.innerHTML = '<div class="tgame-pause-card"><h1>遊戲已暫停</h1><p aria-live="polite"></p><div class="btn-row"><button class="btn btn-green" type="button">繼續</button><button class="btn btn-sky" type="button">離開</button></div></div>';
  document.body.appendChild(overlay);
  const message = overlay.querySelector("p");
  const [resume, leave] = overlay.querySelectorAll("button");
  let active = false;
  const isUsable = () => innerWidth >= minWidth && innerHeight >= minHeight && (!landscape || innerWidth >= innerHeight);
  function hide() {
    active = false;
    overlay.hidden = true;
    document.querySelector(".stage").inert = false;
  }
  function update() {
    const usable = isUsable();
    if (!usable && onBlock()) {
      const wasActive = active;
      active = true;
      overlay.hidden = false;
      document.querySelector(".stage").inert = true;
      if (!wasActive) overlay.focus({ preventScroll: true });
    }
    if (!active) return;
    resume.disabled = !usable;
    message.textContent = usable
      ? "畫面已恢復，按「繼續」恢復遊玩。分數與剩餘時間已保留。"
      : `請${landscape ? "將裝置轉為橫向，或" : ""}放大視窗後繼續。分數與剩餘時間已保留。`;
  }
  resume.addEventListener("click", async () => {
    if (!isUsable() || resume.disabled) return;
    resume.disabled = true;
    if (await onResume()) hide();
    else update();
  });
  // onLeave 會先跳出頁面內的離開確認（確認框疊在暫停畫面上），確定後才存檔導頁。
  // 等待期間停用避免連點；按「繼續遊戲」取消時留在暫停畫面並恢復可按。
  leave.addEventListener("click", async () => {
    leave.disabled = true;
    try { await onLeave(); } finally { leave.disabled = false; }
  });
  window.addEventListener("resize", update);
  return { update, hide, isUsable };
}
