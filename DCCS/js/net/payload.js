// 成績本文。回傳物件就是平台實際收到的內容；各欄位的意思見 DCCS/README.md 的「成績」。
// 送出、留底與補送走 shared/score-outbox.js 的 WebGameOutbox.submit（#187），和另外四款遊戲同一條路。

/**
 * @param {{student: object, mode: 'single'|'double', submissionId: string,
 *   startTime: number, endTime: number, duration: number, summary: object}} args
 *   summary 是 createStats().summary()，欄位名稱就是送出的 apiname（加 DCCS_ 前綴）；時間都是整數毫秒。
 */
export function buildPayload({ student, mode, submissionId, startTime, endTime, duration, summary }) {
  const { levelAccuracy, avgReactionMs, ...counts } = summary;
  const stats = { ...counts, duration };
  // 一題都沒結算、整局都沒轉過閥門時，這兩項不送。
  if (levelAccuracy.length > 0) stats.levelAccuracy = levelAccuracy.map((value) => Number(value.toFixed(4))).join(',');
  if (avgReactionMs !== null) stats.avgReactionMs = avgReactionMs;

  return {
    lessonId: 'lesson_DCCS',
    data: {
      grade: student.grade,
      caseId: student.caseId,
      school: student.school,
      currentDay: student.currentDay,
      startTime,
      endTime,
      mode,
      submissionId,
      stats: Object.entries(stats).map(([name, value]) => ({ apiname: `DCCS_${name}`, value })),
    },
  };
}
