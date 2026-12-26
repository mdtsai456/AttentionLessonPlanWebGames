// 漂浮泡泡的出題與方向判定；不碰畫面。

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
