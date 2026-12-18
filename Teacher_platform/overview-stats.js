// 場域總覽的計算。只有純函式，不碰畫面與網路，單元測試直接載入這個檔。
//
// 療程：做一個月、休一個月、做一個月，每週 3 次，共 24 次。
// 每 3 次算一個訓練週（共 8 週）；第 1～12 次是第一個月，第 13～24 次是第二個月。
// 平均只算單人場：雙人是兩人合作，正確率的意義不同。
(function (global) {
  const GAME_IDS = ["DCCS", "DAT", "EFT", "TGame", "InstructionGame"];
  const TOTAL_DAYS = 24;
  const DAYS_PER_WEEK = 3;
  const WEEKS = TOTAL_DAYS / DAYS_PER_WEEK;
  const WEEKS_PER_CYCLE = WEEKS / 2;
  const ALL_GAMES = "all";

  function gameIdOf(gameType) {
    const text = String(gameType || "");
    if (text === "IM" || text === "InstructionGame") return "InstructionGame";
    if (text.toUpperCase() === "TGAME") return "TGame";
    return text;
  }

  function finiteOrNull(value) {
    // Number(null) 是 0，要先排除，才不會把沒有紀錄當成 0。
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  /** 沒有值回 null，不回 0：沒來的人不能被算成 0 分。 */
  function mean(values) {
    const numbers = values.filter((value) => value != null);
    return numbers.length ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length : null;
  }

  function weekOf(day) {
    return Math.ceil(day / DAYS_PER_WEEK);
  }

  function cycleOf(day) {
    return day <= TOTAL_DAYS / 2 ? 1 : 2;
  }

  function levelCount(stats) {
    const value = stats && stats.levelAccuracy;
    if (Array.isArray(value)) return value.length;
    if (typeof value === "string" && value.trim()) return value.split(",").length;
    return 0;
  }

  function modeOf(record) {
    return String(record.mode || "single").toLowerCase();
  }

  /** 後半那一列：從第 4 關開始的一局，送 stage 6，各關正確率只有 3 個值。 */
  function isSecondHalf(record) {
    return Number(record.stats && record.stats.stage) === 6 && levelCount(record.stats) === 3;
  }

  function questionsOf(stats) {
    const total = finiteOrNull(stats.questionCount);
    if (total != null) return total;
    // 指令出擊不送總題數，改用答對加答錯。
    return (finiteOrNull(stats.correctCount) || 0) + (finiteOrNull(stats.wrongCount) || 0);
  }

  function rowResult(record) {
    const stats = record.stats || {};
    const stage = finiteOrNull(stats.stage);
    return {
      complete: stage != null && stage > 3,
      accuracy: finiteOrNull(stats.accuracy),
      reactionMs: finiteOrNull(stats.avgReactionMs),
    };
  }

  /** 合併前後半：正確率是合計答對 ÷ 合計題數，反應時間依題數加權。與逐日頁面的算法相同。 */
  function mergeHalves(first, second) {
    const parts = [first.stats || {}, second.stats || {}];
    const questions = parts.reduce((sum, stats) => sum + questionsOf(stats), 0);
    const correct = parts.every((stats) => finiteOrNull(stats.correctCount) == null)
      ? null
      : parts.reduce((sum, stats) => sum + (finiteOrNull(stats.correctCount) || 0), 0);
    const timed = parts.filter((stats) => finiteOrNull(stats.avgReactionMs) != null && questionsOf(stats) > 0);
    const weight = timed.reduce((sum, stats) => sum + questionsOf(stats), 0);
    return {
      complete: true,
      accuracy: questions > 0 && correct != null ? correct / questions : null,
      reactionMs: weight > 0
        ? timed.reduce((sum, stats) => sum + Number(stats.avgReactionMs) * questionsOf(stats), 0) / weight
        : null,
    };
  }

  function stageOf(record) {
    return finiteOrNull(record.stats && record.stats.stage) || 0;
  }

  /** 幾列裡挑一列：關卡高的優先，其次有各關正確率的，再其次較晚的。與逐日頁面的 furthestRow 相同。 */
  function pickRow(rows) {
    return rows.reduce((best, row) => {
      if (!best) return row;
      // 舊資料的 stage 可能大於 6，一律當成打完 6 關。
      const reach = (item) => Math.min(stageOf(item), 6);
      if (reach(row) !== reach(best)) return reach(row) > reach(best) ? row : best;
      const levels = (item) => Number(levelCount(item.stats) > 0);
      if (levels(row) !== levels(best)) return levels(row) > levels(best) ? row : best;
      return String(row.startTime) >= String(best.startTime) ? row : best;
    }, null);
  }

  /**
   * 同一次、同一款、同一模式的幾列，算成一個結果。規則與逐日頁面（app.js）相同：
   * 有完整 6 關的一列就用它；否則後半配較早的最後一筆前半後合併；都沒有就取關卡最高的一列。
   */
  function playResult(rows) {
    const byTime = rows.slice().sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
    const whole = byTime.filter((row) => stageOf(row) >= 6 && !isSecondHalf(row));
    if (whole.length) return rowResult(pickRow(whole));

    let pair = null;
    byTime.forEach((second) => {
      if (!isSecondHalf(second)) return;
      const firsts = byTime.filter((row) =>
        Number(row.stats && row.stats.stage) === 3 && String(row.startTime) < String(second.startTime));
      if (firsts.length) pair = { first: firsts[firsts.length - 1], second };
    });
    if (pair) return mergeHalves(pair.first, pair.second);

    return rowResult(pickRow(byTime));
  }

  /**
   * 一位學生的成績整理成「第幾次 → 每款的結果」。
   * 回傳 { days: { [day]: { complete, games: { [gameId]: { complete, single } } } },
   *         completedDays, partialDays, lastDay }。
   * single 是單人場的 { accuracy, reactionMs }，那一次該款沒有單人場時是 null。
   */
  function summarizeStudent(records) {
    const grouped = {};
    (records || []).forEach((record) => {
      const day = Number(record.currentDay);
      const gameId = gameIdOf(record.gameType);
      if (!Number.isInteger(day) || day < 1 || day > TOTAL_DAYS || !GAME_IDS.includes(gameId)) return;
      const byGame = (grouped[day] = grouped[day] || {});
      const byMode = (byGame[gameId] = byGame[gameId] || {});
      (byMode[modeOf(record)] = byMode[modeOf(record)] || []).push(record);
    });

    const days = {};
    let completedDays = 0;
    let partialDays = 0;
    let lastDay = null;
    Object.keys(grouped).map(Number).sort((a, b) => a - b).forEach((day) => {
      const games = {};
      Object.entries(grouped[day]).forEach(([gameId, byMode]) => {
        const results = Object.fromEntries(
          Object.entries(byMode).map(([mode, rows]) => [mode, playResult(rows)])
        );
        games[gameId] = {
          // 做完一次看的是有沒有玩完，單人或雙人都算。
          complete: Object.values(results).some((result) => result.complete),
          single: results.single || null,
        };
      });
      const complete = GAME_IDS.every((gameId) => games[gameId] && games[gameId].complete);
      days[day] = { complete, games };
      if (complete) completedDays += 1;
      else partialDays += 1;
      lastDay = day;
    });
    return { days, completedDays, partialDays, lastDay };
  }

  /** 這位學生在這些次數裡，某一款的單人平均。 */
  function gameMean(summary, gameId, metric, includeDay) {
    return mean(Object.entries(summary.days)
      .filter(([day]) => includeDay(Number(day)))
      .map(([, entry]) => {
        const single = entry.games[gameId] && entry.games[gameId].single;
        return single ? single[metric] : null;
      }));
  }

  /** 這位學生在這些次數裡的數字。全部遊戲時，各款先各自平均，再等權平均。 */
  function studentValue(summary, game, metric, includeDay, gameIds) {
    const ids = gameIds || (game === ALL_GAMES ? GAME_IDS : [game]);
    return mean(ids.map((gameId) => gameMean(summary, gameId, metric, includeDay)));
  }

  /** 一位學生第 1～8 週的數字，沒資料的週是 null。 */
  function studentWeekly(summary, { game = ALL_GAMES, metric = "accuracy" } = {}) {
    return Array.from({ length: WEEKS }, (_, index) =>
      studentValue(summary, game, metric, (day) => weekOf(day) === index + 1));
  }

  /**
   * 一位學生第一個月與第二個月的數字。
   * first、second、change 只用兩個月都有成績的遊戲，前後才是同一批遊戲；配不成對時 change 是 null。
   * firstAll、secondAll 是那個月手上所有成績的平均，單獨顯示「這個月的正確率」時用。
   */
  function studentCycles(summary, { game = ALL_GAMES, metric = "accuracy" } = {}) {
    const ids = game === ALL_GAMES ? GAME_IDS : [game];
    const inCycle = (cycle) => (day) => cycleOf(day) === cycle;
    const paired = ids.filter((gameId) =>
      gameMean(summary, gameId, metric, inCycle(1)) != null
      && gameMean(summary, gameId, metric, inCycle(2)) != null);
    const firstAll = studentValue(summary, game, metric, inCycle(1));
    const secondAll = studentValue(summary, game, metric, inCycle(2));
    if (!paired.length) return { first: firstAll, second: secondAll, change: null, firstAll, secondAll };
    const first = studentValue(summary, game, metric, inCycle(1), paired);
    const second = studentValue(summary, game, metric, inCycle(2), paired);
    return { first, second, change: second - first, firstAll, secondAll };
  }

  /** 場域第 1～8 週：每位學生先算自己的，再把有資料的學生平均起來。 */
  function schoolWeekly(summaries, options = {}) {
    const perStudent = summaries.map((summary) => studentWeekly(summary, options));
    return Array.from({ length: WEEKS }, (_, index) => {
      const values = perStudent.map((weeks) => weeks[index]).filter((value) => value != null);
      return { week: index + 1, value: mean(values), students: values.length };
    });
  }

  /** 場域第一個月對第二個月。只算兩個月都有成績的學生，前後才是同一群人。 */
  function schoolCycles(summaries, options = {}) {
    const paired = summaries
      .map((summary) => studentCycles(summary, options))
      .filter((cycles) => cycles.change != null);
    const first = mean(paired.map((cycles) => cycles.first));
    const second = mean(paired.map((cycles) => cycles.second));
    return {
      first,
      second,
      change: first != null && second != null ? second - first : null,
      students: paired.length,
    };
  }

  /** 五款遊戲各自的第一個月對第二個月。 */
  function schoolGames(summaries, metric = "accuracy") {
    return GAME_IDS.map((gameId) => ({ gameId, ...schoolCycles(summaries, { game: gameId, metric }) }));
  }

  global.WebGameOverviewStats = {
    GAME_IDS,
    ALL_GAMES,
    TOTAL_DAYS,
    WEEKS,
    WEEKS_PER_CYCLE,
    weekOf,
    cycleOf,
    summarizeStudent,
    studentWeekly,
    studentCycles,
    schoolWeekly,
    schoolCycles,
    schoolGames,
  };
})(typeof window !== "undefined" ? window : globalThis);
