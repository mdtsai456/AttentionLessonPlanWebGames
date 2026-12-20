// 成績 payload。回傳物件就是平台實際收到的內容；各欄位的意思見 DCCS/README.md 的「成績」。
// 送出、留底與補送走 shared/score-outbox.js 的 WebGameOutbox.submit（#187），和另外四款遊戲同一條路。

const STATS_PREFIX = 'DCCS_';

function requiredInteger(value, name) {
  const normalized =
    value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'ms')
      ? Number(value.ms)
      : Number(value);
  if (!Number.isSafeInteger(normalized)) {
    throw new Error(`buildPayload: ${name} must be a safe integer`);
  }
  return normalized;
}

/**
 * @param {{lessonId: string, student: object, summary: object}} args
 * @returns {object}
 */
export function buildPayload({ lessonId, student, summary }) {
  const { grade, caseId, school, currentDay, startTime, endTime } = student || {};
  const normalizedCurrentDay = requiredInteger(currentDay, 'currentDay');
  const normalizedStartTime = requiredInteger(startTime, 'startTime');
  const normalizedEndTime = requiredInteger(endTime, 'endTime');

  const stats = [
    { apiname: `${STATS_PREFIX}correct`, value: summary.correct_count },
    { apiname: `${STATS_PREFIX}wrong`, value: summary.wrong_count },
    { apiname: `${STATS_PREFIX}accuracy`, value: summary.accuracy },
    { apiname: `${STATS_PREFIX}duration`, value: summary.duration },
    { apiname: `${STATS_PREFIX}stage`, value: summary.stage },
    { apiname: `${STATS_PREFIX}frameCorrectCount`, value: summary.frameCorrectCount },
    { apiname: `${STATS_PREFIX}frameWrongCount`, value: summary.frameWrongCount },
    { apiname: `${STATS_PREFIX}categoryCorrectCount`, value: summary.categoryCorrectCount },
    { apiname: `${STATS_PREFIX}categoryWrongCount`, value: summary.categoryWrongCount },
    { apiname: `${STATS_PREFIX}modelCorrectCount`, value: summary.modelCorrectCount },
    { apiname: `${STATS_PREFIX}modelWrongCount`, value: summary.modelWrongCount },
    { apiname: `${STATS_PREFIX}levelsPlayed`, value: summary.levelsPlayed },
  ];

  const played = Array.isArray(summary.levelAccuracy) ? summary.levelAccuracy : [];
  const stageCount = Number(summary.stage);
  const kept = Number.isFinite(stageCount) && stageCount > 0
    ? played.slice(0, stageCount)
    : played;
  if (kept.length) {
    stats.push({
      apiname: `${STATS_PREFIX}levelAccuracy`,
      value: kept.map((value) => Number(value.toFixed(4))).join(','),
    });
  }
  if (Number.isFinite(summary.avgReactionMs)) {
    stats.push({ apiname: `${STATS_PREFIX}avgReactionMs`, value: summary.avgReactionMs });
  }
  if (Number.isFinite(summary.questionCount)) {
    stats.push({ apiname: `${STATS_PREFIX}questionCount`, value: summary.questionCount });
  }

  return {
    lessonId,
    data: {
      grade,
      caseId,
      school,
      currentDay: normalizedCurrentDay,
      startTime: normalizedStartTime,
      endTime: normalizedEndTime,
      mode: 'single',
      stats,
    },
  };
}
