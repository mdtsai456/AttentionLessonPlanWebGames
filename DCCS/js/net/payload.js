// 一位玩家的成績內容：起訖時間與 DCCS_* 統計。各欄位的意思見 DCCS/README.md 的「成績」。
// 學生身分、模式與 submissionId 由 shared/game-session.js 加上，送出、留底與補送走 shared/score-outbox.js（#187），
// 和另外四款遊戲同一條路。

/**
 * @param {{startTime: number, endTime: number, duration: number, summary: object}} args
 *   summary 是 createStats().summary()，欄位名稱就是送出的 apiname（加 DCCS_ 前綴）；時間都是整數毫秒。
 */
export function buildResult({ startTime, endTime, duration, summary }) {
  const { levelAccuracy, avgReactionMs, ...counts } = summary;
  const stats = { ...counts, duration };
  // 一題都沒結算、整局都沒轉過閥門時，這兩項不送。
  if (levelAccuracy.length > 0) stats.levelAccuracy = levelAccuracy.map((value) => Number(value.toFixed(4))).join(',');
  if (avgReactionMs !== null) stats.avgReactionMs = avgReactionMs;

  return {
    startTime,
    endTime,
    stats: Object.entries(stats).map(([name, value]) => ({ apiname: `DCCS_${name}`, value })),
  };
}
