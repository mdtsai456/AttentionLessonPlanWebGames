// =============================================================================
// Teacher_platform / 被退回的成績（#139）
// 學生那台電腦上被系統退回的成績會回報後端（shared/score-outbox.js）。這裡列出老師場域還沒處理的，
// 老師不必走到那台電腦就知道；處理好（在那台電腦下載檔案交給管理人員，或確認不必補）後按「已處理」。
// 沒有任何一筆時整塊不顯示。要在 api.js 之後載入。
// =============================================================================

(function (global) {
  const section = document.getElementById("rejected-scores");
  const sub = document.getElementById("rejected-sub");
  const tbody = document.getElementById("rejected-tbody");
  const status = document.getElementById("rejected-status");
  const refresh = document.getElementById("rejected-refresh");

  const TAIPEI = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });

  let token = null;
  let loading = null;

  /** 後端的 UTC「YYYY-MM-DD HH:MM:SS」轉成台灣時間。 */
  function taipeiTime(value) {
    if (typeof value !== "string" || !value) return "--";
    const date = new Date(`${value.trim().replace(" ", "T")}Z`);
    if (Number.isNaN(date.getTime())) return value;
    const part = Object.fromEntries(TAIPEI.formatToParts(date).map(({ type, value: text }) => [type, text]));
    return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
  }

  function gameText(item) {
    const api = global.WebGameApi;
    const game = api.GAMES.find((entry) => entry.id === api.mapGameId(item.gameType));
    const name = game ? game.name : item.gameType || "未知遊戲";
    const parts = [item.mode === "double" ? "雙人" : "單人"];
    if (Number.isFinite(item.stage)) parts.push(`第 ${item.stage} 關`);
    return `${name}（${parts.join("，")}）`;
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

  function render(body) {
    const items = Array.isArray(body.rejected) ? body.rejected : [];
    const total = Number.isFinite(body.total) ? body.total : items.length;
    section.hidden = total === 0;
    const more = total > items.length ? `，這裡列出最新的 ${items.length} 筆` : "";
    sub.textContent = `共 ${total} 筆還沒處理${more}。`;
    tbody.replaceChildren(...items.map((item) => {
      const row = document.createElement("tr");
      const student = item.account ? `${item.account}（${item.studentKey}）` : item.studentKey;
      const day = Number.isFinite(item.currentDay) ? `第 ${item.currentDay} 天` : "--";
      row.append(cell(student), cell(gameText(item)), cell(day), cell(reasonText(item)), cell(taipeiTime(item.reportedAt)));
      const action = document.createElement("td");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn-text";
      button.textContent = "已處理";
      button.setAttribute("aria-label", `${student} 的${gameText(item)}已處理`);
      button.addEventListener("click", () => resolve(item.id, button));
      action.append(button);
      row.append(action);
      return row;
    }));
  }

  async function load() {
    if (!token) return;
    if (loading) return loading;
    refresh.disabled = true;
    loading = (async () => {
      try {
        const res = await global.WebGameApi.authGet("/me/rejected-scores", token);
        // 舊後端沒有這個端點：當作沒有，不顯示。
        if (res.status === 404) {
          render({ rejected: [], total: 0 });
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        render(await res.json());
        status.textContent = "";
      } catch (_err) {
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

  async function resolve(id, button) {
    button.disabled = true;
    status.textContent = "";
    try {
      const res = await global.WebGameApi.authPost(`/me/rejected-scores/${encodeURIComponent(id)}/resolve`, token);
      // 已經有人處理過是 200 {resolved: false}。404 是這一筆已不存在（例如學生被刪除）或不是這個場域的：
      // 都當成不用再列。
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    } catch (_err) {
      button.disabled = false;
      status.textContent = "標記失敗，請稍後再試。";
      return;
    }
    // 正在讀的清單是標記之前發出的，可能還有這一列：等它結束再重讀一次。
    if (loading) await loading;
    await load();
  }

  refresh.addEventListener("click", () => load());

  global.WebGameRejected = {
    /** 老師登入後呼叫一次。 */
    init(teacherToken) {
      token = teacherToken;
      return load();
    },
    load,
  };
})(window);
