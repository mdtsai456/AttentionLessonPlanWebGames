// 老師平台各畫面共用的顯示小工具（app.js、overview.js、rejected.js）。只有純函式，單元測試直接載入這個檔。
(function (global) {
  /** 後端資料放進 innerHTML 前先跳脫，不把欄位內容當成標籤。 */
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
    ));
  }

  /** 施測都在台灣，時間一律以台灣時間（UTC+8）顯示，不跟著裝置時區。 */
  const TAIPEI_TIME = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });

  /**
   * 後端時間字串是 ISO 8601 UTC（"YYYY-MM-DDTHH:MM:SSZ"，#196），換成台灣時間後用 "YYYY-MM-DD HH:MM:SS" 顯示；
   * seconds 為 false 時只到分鐘。
   * 空值回空字串，由呼叫端決定要顯示什麼；看不懂的字串原樣顯示。
   */
  function taipeiTime(value, { seconds = true } = {}) {
    if (typeof value !== "string" || !value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    const part = Object.fromEntries(TAIPEI_TIME.formatToParts(date).map(({ type, value: text }) => [type, text]));
    const time = `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
    return seconds ? `${time}:${part.second}` : time;
  }

  /** 指令出擊量的是完成一個任務的時間，不是按鍵反應。 */
  function reactionLabel(gameId) {
    return gameId === "IM" ? "平均任務用時" : "平均反應時間";
  }

  global.WebGameTeacherFormat = { escapeHtml, reactionLabel, taipeiTime };
})(typeof window !== "undefined" ? window : globalThis);
