// 同一個課次已完成前半（第 1～3 關）時，下次進遊戲從第 4 關開始。看後端這個課次的成績，換裝置也成立。
// 課次是登入時填的「第幾天」（currentDay），不是日曆日期：隔天用同一個課次登入，照樣從第 4 關補完。
(function (global) {
  const TIMEOUT_MS = 5000;
  // 先等載入時的補送，最多這麼久（同 Select/app.js 的 resentScores）。
  const FLUSH_WAIT_MS = 3000;

  /** sessionStorage 的 key 與 fallback 同 Select/app.js 的 fetchStudentProgress。 */
  function slotLogin(slot) {
    return {
      token: sessionStorage.getItem(`student${slot}_token`)
        || (slot === 1 ? sessionStorage.getItem("token") : ""),
      studentKey: sessionStorage.getItem(`student${slot}_key`),
      school: sessionStorage.getItem(`student${slot}_school`)
        || (slot === 1 ? sessionStorage.getItem("school") : ""),
      day: sessionStorage.getItem(`student${slot}_day`)
        || (slot === 1 ? sessionStorage.getItem("current_day") || sessionStorage.getItem("currentDay") : "")
        || "1",
    };
  }

  /**
   * 同一個課次、同遊戲、同模式的紀錄裡有 stage 3，而且沒有 stage 4 以上。
   * 沒有 stage 的紀錄和選遊戲頁一樣當成已完成（progressFromRecord 算 100%）。
   */
  function onlyFirstHalf(records, gameId, day, mode) {
    let firstHalf = false;
    for (const record of records) {
      if (global.WebGameApi.mapGameId(record.gameType) !== gameId) continue;
      if (Number(record.currentDay) !== Number(day) || record.mode !== mode) continue;
      const stage = record.stats ? Number(record.stats.stage) : NaN;
      if (!Number.isFinite(stage) || stage >= 4) return false;
      if (stage === 3) firstHalf = true;
    }
    return firstHalf;
  }

  async function slotOnlyFirstHalf(slot, gameId, mode) {
    const { token, studentKey, school, day } = slotLogin(slot);
    if (!token || !studentKey || !school) return false;
    try {
      const res = await global.WebGameApi.authGet(
        `/students/${encodeURIComponent(studentKey)}/report?school=${encodeURIComponent(school)}`,
        token
      );
      if (!res.ok) return false;
      const body = await res.json();
      return Array.isArray(body && body.records) && onlyFirstHalf(body.records, gameId, day, mode);
    } catch (_err) {
      return false;
    }
  }

  /**
   * 等載入時的補送結束（最多 3 秒）。第 3 關的成績還留在這台電腦（例如中場自動存檔失敗後重新整理）時，
   * 補送寫進去之前就查報表，會從第 1 關開始，那天又多一筆第 3 關。沒有待送成績時補送立刻結束。
   * flush 預設是 score-outbox.js 的 WebGameOutbox.flush；賽道攔截沒有載入它，傳自己的 flushPendingResults。
   */
  function waitForResend(flush, setTimer) {
    if (typeof flush !== "function") return Promise.resolve();
    let resent;
    try {
      resent = Promise.resolve(flush()).catch(() => {});
    } catch (_err) {
      return Promise.resolve();
    }
    return Promise.race([resent, new Promise((resolve) => setTimer(resolve, FLUSH_WAIT_MS))]);
  }

  /**
   * 回傳這一局的起始關：每個 slot 都只完成前半時回 4，否則回 1。不會 reject。
   * 先等補送（見 waitForResend），之後查報表超過 5 秒沒結果也回 1，不讓學生卡在載入畫面。
   * 逾時用不受遊戲暫停影響的計時器。
   */
  function startStage(gameId, { mode, slots, flush }) {
    const setTimer = (global.WebGameRuntime && global.WebGameRuntime.nativeSetTimeout) || global.setTimeout;
    const outbox = global.WebGameOutbox;
    const resend = flush || (outbox && typeof outbox.flush === "function" ? () => outbox.flush() : null);
    return waitForResend(resend, setTimer).then(() => {
      const checks = Promise.all(slots.map((slot) => slotOnlyFirstHalf(slot, gameId, mode)))
        .then((results) => (results.every(Boolean) ? 4 : 1));
      const timeout = new Promise((resolve) => setTimer(() => resolve(1), TIMEOUT_MS));
      return Promise.race([checks, timeout]);
    });
  }

  global.WebGameSecondHalf = { startStage };
})(window);
