// =============================================================================
// Teacher_platform / 被退回的成績（#139）
// 學生那台電腦上被系統退回的成績會回報後端（shared/score-outbox.js）。這裡列出老師場域還沒處理的，
// 老師不必走到那台電腦就知道；處理好（在那台電腦下載檔案交給管理人員，或確認不必補）後按「已處理」。
// 沒有任何一筆時整塊不顯示。要在 api.js、format.js 之後載入。
// =============================================================================

(function (global) {
  const section = document.getElementById("rejected-scores");
  const sub = document.getElementById("rejected-sub");
  const tbody = document.getElementById("rejected-tbody");
  const status = document.getElementById("rejected-status");
  const refresh = document.getElementById("rejected-refresh");

  let loading = null;

  /** 回報時間只到分鐘，台灣時間。 */
  function reportedText(value) {
    return global.WebGameTeacherFormat.taipeiTime(value, { seconds: false }) || "--";
  }

  /** [遊戲名稱, "（單人或雙人，第幾關）"] */
  function gameParts(item) {
    const game = global.WebGameGames.find((entry) => entry.id === item.gameType);
    const name = game ? game.name : item.gameType || "未知遊戲";
    const parts = [item.mode === "double" ? "雙人" : "單人"];
    if (Number.isFinite(item.stage)) parts.push(`第 ${item.stage} 關`);
    return [name, `（${parts.join("，")}）`];
  }

  function reasonText(item) {
    if (item.reason) return item.reason;
    if (Number.isFinite(item.status)) return `系統拒絕（HTTP ${item.status}）`;
    return "原因不明";
  }

  function cell(text) {
    const td = document.createElement("td");
    td.textContent = text;
    return td;
  }

  /** 窄畫面放不下時只在段與段之間換行，每一段自己不拆開（style.css 的 .rejected-parts）。 */
  function partsCell(parts, separator = "") {
    const td = document.createElement("td");
    td.className = "rejected-parts";
    parts.forEach((part, index) => {
      const span = document.createElement("span");
      span.textContent = part;
      td.append(index ? separator : "", span);
    });
    return td;
  }

  function render({ rejected: items, total }) {
    section.hidden = total === 0;
    const more = total > items.length ? `，這裡列出最新的 ${items.length} 筆` : "";
    sub.textContent = `共 ${total} 筆還沒處理${more}。`;
    tbody.replaceChildren(...items.map((item) => {
      const row = document.createElement("tr");
      const student = item.studentKey;
      const day = Number.isFinite(item.currentDay) ? `第 ${item.currentDay} 天` : "--";
      const reason = cell(reasonText(item));
      reason.className = "rejected-reason";
      // 回報時間是「日期 時間」，中間的空白是唯一能換行的地方。
      row.append(cell(student), partsCell(gameParts(item)), cell(day), reason, partsCell(reportedText(item.reportedAt).split(" "), " "));
      const action = document.createElement("td");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn-text";
      button.textContent = "已處理";
      button.setAttribute("aria-label", `${student} 的${gameParts(item).join("")}已處理`);
      button.addEventListener("click", () => resolve(item, button));
      action.append(button);
      row.append(action);
      return row;
    }));
  }

  async function load() {
    if (loading) return loading;
    refresh.disabled = true;
    loading = (async () => {
      try {
        render(await global.WebGameApi.authGetJson("/me/rejected-scores", global.WebGameAuth.teacher().token));
        status.textContent = "";
      } catch {
        // 讀不到時要說，不能看起來像沒有被退回的成績。
        section.hidden = false;
        sub.textContent = "被退回的成績讀取失敗，請按「重新整理」再試。";
        tbody.replaceChildren();
      } finally {
        refresh.disabled = false;
        loading = null;
      }
    })();
    return loading;
  }

  async function resolve(item, button) {
    button.disabled = true;
    status.textContent = "";
    let changed = false;
    try {
      // 帶上清單寫的關卡：這一局剛才又有較高的關卡被退回時，後端回 409、不標記。
      const res = await global.WebGameApi.authPostTimed(
        `/me/rejected-scores/${item.id}/resolve`, global.WebGameAuth.teacher().token, { stage: item.stage ?? null }
      );
      changed = res.status === 409;
      // 已經有人處理過是 200 {resolved: false}。404 是這一筆已不存在（例如學生被刪除）或不是這個場域的：
      // 都當成不用再列。
      if (!res.ok && !changed && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    } catch {
      button.disabled = false;
      status.textContent = "標記失敗，請稍後再試。";
      return;
    }
    // 正在讀的清單是標記之前發出的，可能還有這一列：等它結束再重讀一次。
    if (loading) await loading;
    await load();
    if (changed) status.textContent = "這一局剛才又有新的成績被退回，請確認後再按「已處理」。";
    // 剛按的按鈕已經不在了：焦點移到「重新整理」，用鍵盤的人不會從頁面開頭重來。
    if (!section.hidden) refresh.focus();
  }

  refresh.addEventListener("click", () => load());

  global.WebGameRejected = { load };
})(window);
