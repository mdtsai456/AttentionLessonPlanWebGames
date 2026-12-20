// 場域總覽的計算，以及逐日頁面也用的「同一天同一款挑哪一列、前後半怎麼合併」（playDetail）。
// 只有純函式，不碰畫面與網路，單元測試直接載入這個檔。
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

  /** 各關正確率。後端給數字陣列；舊資料可能是逗號分隔的字串。沒有時是 null。 */
  function parseLevelAccuracy(stats) {
    const value = stats && stats.levelAccuracy;
    const parts = Array.isArray(value) ? value
      : typeof value === "string" && value.trim() ? value.split(",")
        : [];
    const numbers = parts.map(Number).filter((number) => Number.isFinite(number));
    return numbers.length ? numbers : null;
  }

  function modeOf(record) {
    return String(record.mode || "single").toLowerCase();
  }

  /** 打到第幾關（1～6）。舊資料的 stage 可能大於 6，一律當成打完 6 關。沒有 stage 時是 null。 */
  function reachOf(record) {
    const stage = finiteOrNull(record.stats && record.stats.stage);
    return stage != null && stage > 0 ? Math.min(stage, 6) : null;
  }

  /**
   * 後半那一列：從第 4 關開始的一局，送 stage 6，各關正確率只有第 4～6 關這 3 個值。
   * 打完整局的 stage 6 一定有 6 個值，不會認錯。
   */
  function isSecondHalf(record) {
    const levels = parseLevelAccuracy(record.stats);
    return Number(record.stats && record.stats.stage) === 6 && levels != null && levels.length === 3;
  }

  function compareText(a, b) {
    const x = String(a ?? "");
    const y = String(b ?? "");
    return x < y ? -1 : x > y ? 1 : 0;
  }

  /**
   * 兩列的先後：先比開始時間（後端給固定寬度的 UTC 字串，比字串就是先後），
   * 同一秒開始時再比 sessionId。只看資料本身，不看後端回傳的順序。
   */
  function compareStart(a, b) {
    return compareText(a.startTime, b.startTime) || compareText(a.sessionId, b.sessionId);
  }

  /** 一列的數字。沒有紀錄的欄位是 null，不是 0。 */
  function rowDetail(record) {
    const stats = record.stats || {};
    return {
      reached: reachOf(record),
      accuracy: finiteOrNull(stats.accuracy),
      levelAccuracy: parseLevelAccuracy(stats),
      duration: finiteOrNull(stats.duration),
      avgReactionMs: finiteOrNull(stats.avgReactionMs),
      questionCount: finiteOrNull(stats.questionCount),
      aimRatio: finiteOrNull(stats.aimRatio),
      focusMs: finiteOrNull(stats.focusMs),
      correctCount: finiteOrNull(stats.correctCount),
      wrongCount: finiteOrNull(stats.wrongCount),
    };
  }

  /**
   * 合併前後半兩列：次數、時長相加；正確率是合計答對 ÷ 合計題數；反應時間依題數加權，
   * 準心對準時長比依遊玩時間加權；各關正確率前 3 個接後 3 個。
   */
  function mergeHalves(firstRow, secondRow) {
    const first = rowDetail(firstRow);
    const second = rowDetail(secondRow);
    const sum = (key) => (first[key] == null && second[key] == null ? null : (first[key] || 0) + (second[key] || 0));
    // 指令出擊不送總題數，改用答對加答錯。
    const questions = (part) => (part.questionCount != null ? part.questionCount : (part.correctCount || 0) + (part.wrongCount || 0));
    const weighted = (key, weight) => {
      const parts = [first, second].filter((part) => part[key] != null && weight(part) > 0);
      const total = parts.reduce((acc, part) => acc + weight(part), 0);
      return total > 0 ? parts.reduce((acc, part) => acc + part[key] * weight(part), 0) / total : null;
    };
    const totalQuestions = questions(first) + questions(second);
    const correct = sum("correctCount");
    // 前半沒有各關正確率時，第 1～3 關是 null（畫面顯示「尚無各關紀錄」）。
    const firstLevels = Array.from({ length: 3 }, (_, index) => (first.levelAccuracy || [])[index] ?? null);
    return {
      reached: 6,
      accuracy: totalQuestions > 0 && correct != null ? correct / totalQuestions : null,
      levelAccuracy: firstLevels.concat(second.levelAccuracy),
      duration: sum("duration"),
      avgReactionMs: weighted("avgReactionMs", questions),
      questionCount: sum("questionCount"),
      aimRatio: weighted("aimRatio", (part) => part.duration || 0),
      focusMs: sum("focusMs"),
      correctCount: correct,
      wrongCount: sum("wrongCount"),
    };
  }

  /**
   * 幾列裡挑一列：關卡高的優先；同關卡時有各關正確率的優先；再相同時取較晚開始的（compareStart）。
   * 同分時挑哪一列只由資料決定，逐日頁面和總覽才會一致。
   */
  function pickRow(rows) {
    const reach = (row) => reachOf(row) || 0;
    const hasLevels = (row) => Number(parseLevelAccuracy(row.stats) != null);
    return rows.reduce((best, row) => {
      if (!best) return row;
      const order = reach(row) - reach(best) || hasLevels(row) - hasLevels(best) || compareStart(row, best);
      return order > 0 ? row : best;
    }, null);
  }

  /**
   * 同一個課次分兩次玩完的前後半。後半配同模式、開始時間比它早的最後一筆 stage 3；
   * 有好幾組（例如單人、雙人各一組）時取後半較晚的那組。配不到回 null。
   * @param ordered 已用 compareStart 排好的列
   */
  function halvesPair(ordered) {
    let pair = null;
    ordered.forEach((second) => {
      if (!isSecondHalf(second)) return;
      const firsts = ordered.filter((row) =>
        modeOf(row) === modeOf(second)
        && Number(row.stats && row.stats.stage) === 3
        && compareText(row.startTime, second.startTime) < 0);
      if (firsts.length) pair = { first: firsts[firsts.length - 1], second };
    });
    return pair;
  }

  /**
   * 同一天、同一款的幾列算成一個結果。逐日頁面的卡片（各模式一起）與總覽（一次一種模式）都用這個：
   * 有完整 6 關的一列就用它；否則把前後半合併；都沒有就取關卡最高的一列。
   * 回傳 rowDetail 的欄位，levelAccuracy 對齊第 1～6 關，不知道的關是 null。沒有任何一列時回 null。
   */
  function playDetail(rows) {
    const ordered = rows.slice().sort(compareStart);
    const whole = ordered.filter((row) => reachOf(row) === 6 && !isSecondHalf(row));
    if (whole.length) return rowDetail(pickRow(whole));

    const pair = halvesPair(ordered);
    if (pair) return mergeHalves(pair.first, pair.second);

    const best = pickRow(ordered);
    if (!best) return null;
    const detail = rowDetail(best);
    // 配不到前半的後半只有第 4～6 關的值，前面補 3 個 null 對到第 4～6 關。
    if (isSecondHalf(best)) detail.levelAccuracy = [null, null, null, ...detail.levelAccuracy];
    return detail;
  }

  /** 總覽要的三個數字。stage 4 以上（含合併後的前後半）才算玩完。 */
  function playResult(rows) {
    const detail = playDetail(rows);
    return {
      complete: detail.reached != null && detail.reached > 3,
      accuracy: detail.accuracy,
      reactionMs: detail.avgReactionMs,
    };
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
    finiteOrNull,
    isSecondHalf,
    compareStart,
    playDetail,
    summarizeStudent,
    studentWeekly,
    studentCycles,
    schoolWeekly,
    schoolCycles,
    schoolGames,
  };
})(typeof window !== "undefined" ? window : globalThis);
