// 漂浮泡泡的出題、方向判定與成績欄位；不碰畫面。

export function shuffleCopy(items) {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index--) {
    const otherIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[otherIndex]] = [shuffled[otherIndex], shuffled[index]];
  }
  return shuffled;
}

export function randomDirection() {
  return Math.random() < 0.5 ? 'right' : 'left';
}

/** 一題：目標泡泡的箭頭方向，與有沒有「反向」虛線。 */
export function createQuestion() {
  return { direction: randomDirection(), opposite: Math.random() < 0.5 };
}

export function getExpectedDirection(question) {
  if (!question.opposite) return question.direction;
  return question.direction === 'left' ? 'right' : 'left';
}

// 只玩後半（第 4～6 關）時前面的關卡是空位（複製後變成 undefined），略過不輸出。
export function levelAccuracyText(levelAccuracies, stageCount) {
  return levelAccuracies
    .slice(0, stageCount)
    .filter((value) => value !== undefined && value !== null)
    .map((value) => Number(value.toFixed(4)))
    .join(',');
}

// 漂浮泡泡 EFT 的成績欄位使用 EFT_ 前綴。
export function buildEftStats(data) {
  return [
    { apiname: 'EFT_correct', value: data.score },
    { apiname: 'EFT_wrong', value: data.wrong },
    { apiname: 'EFT_accuracy', value: data.accuracy },
    { apiname: 'EFT_duration', value: data.duration },
    { apiname: 'EFT_stage', value: data.stage },
    { apiname: 'EFT_levelAccuracy', value: data.levelAccuracy },
    { apiname: 'EFT_avgReactionMs', value: data.avgReactionMs },
    { apiname: 'EFT_questionCount', value: data.questionCount },
  ];
}
