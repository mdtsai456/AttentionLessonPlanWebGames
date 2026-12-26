// 統計彙整。level 是關卡序號；同一題兩列共用 trialIndex。
// correct／wrong／accuracy 以題為單位，兩道閥皆答對才算答對。分項計數以閥為單位。
// 送到平台的各欄位是什麼意思，見 DCCS/README.md 的「成績」。遊玩時間由 dccs.js 計算，這裡不讀時鐘。

export function createStats() {
  const rows = [];
  const trials = [];

  /** 每道閥判定一次。firstInputMs：目標出現到第一次轉這道閥的毫秒數，沒轉過、或轉之前跳過離開詢問是 null。
   * missedMs：該轉而沒轉過（漏答）時，目標出現到判定的毫秒數；其他情況是 null。 */
  function record({ trialIndex, level, valveKind, rule, answerId, correct, firstInputMs, missedMs = null }) {
    rows.push({ trialIndex, level, valveKind, rule, answerId, correct, firstInputMs, missedMs });
  }

  /** 每題的兩道閥皆判定完成後，呼叫一次。correct 表示整題答對。 */
  function recordTrial({ trialIndex, level, correct }) {
    trials.push({ trialIndex, level, correct });
  }

  /**
   * maxLevel 給了就只算到那一關：第 3 關的檢查點在第 4、5 關才再存時（中場送失敗後離開），
   * 不把之後的作答算進去，和中場組的那一份一樣（#187）。沒給時算全部。
   */
  function summary(maxLevel = Infinity) {
    const countedRows = rows.filter((row) => row.level <= maxLevel);
    const countedTrials = trials.filter((trial) => trial.level <= maxLevel);
    let frameCorrectCount = 0;
    let frameWrongCount = 0;
    let categoryCorrectCount = 0;
    let categoryWrongCount = 0;
    let modelCorrectCount = 0;
    let modelWrongCount = 0;
    const levelsSeen = new Set();

    for (const row of countedRows) {
      levelsSeen.add(row.level);
      if (row.rule === 'frame') {
        if (row.correct) frameCorrectCount++;
        else frameWrongCount++;
      } else if (row.rule === 'category') {
        if (row.correct) categoryCorrectCount++;
        else categoryWrongCount++;
      } else if (row.rule === 'model') {
        if (row.correct) modelCorrectCount++;
        else modelWrongCount++;
      }
    }

    const questionCount = countedTrials.length;
    const correct = countedTrials.filter((trial) => trial.correct).length;
    const levels = Array.from(levelsSeen).sort((a, b) => a - b);
    const byLevel = new Map();
    for (const trial of countedTrials) {
      const bucket = byLevel.get(trial.level) || { correct: 0, total: 0 };
      bucket.total += 1;
      if (trial.correct) bucket.correct += 1;
      byLevel.set(trial.level, bucket);
    }
    // 從第一個有玩的關卡連續取到最後一關。只玩後半（第 4～6 關）時是 3 個值。
    const levelAccuracy = [];
    const firstLevel = byLevel.size === 0 ? 1 : Math.min(...byLevel.keys());
    for (let level = firstLevel; level <= 6; level += 1) {
      const bucket = byLevel.get(level);
      if (!bucket || bucket.total === 0) break;
      levelAccuracy.push(bucket.correct / bucket.total);
    }
    const stage = levels.length === 0 ? 0 : levels[levels.length - 1];
    const levelsPlayed = levels.join(',');
    const reactionSamples = countedRows
      .map((row) => row.firstInputMs ?? row.missedMs)
      .filter((value) => value !== null);
    const avgReactionMs = reactionSamples.length
      ? reactionSamples.reduce((sum, value) => sum + value, 0) / reactionSamples.length
      : null;

    return {
      correct,
      wrong: questionCount - correct,
      accuracy: questionCount === 0 ? 0 : correct / questionCount,
      frameCorrectCount,
      frameWrongCount,
      categoryCorrectCount,
      categoryWrongCount,
      modelCorrectCount,
      modelWrongCount,
      stage,
      levelsPlayed,
      levelAccuracy,
      avgReactionMs,
      questionCount,
    };
  }

  return {
    record,
    recordTrial,
    rows: () => rows.slice(),
    trials: () => trials.slice(),
    summary,
  };
}
