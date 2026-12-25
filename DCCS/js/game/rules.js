// 純函式的規則判斷（規則見 SPEC 1.4）。關卡指定物件規則，不從選項內容推導。

/** 形狀閥固定是 frame；物件閥照關卡指定的 model 或 category（levels.json）。 */
export const ruleForValve = (valve, objectRule) => (valve.kind === 'shape' ? 'frame' : objectRule);

export function isCorrect(rule, target, answer) {
  if (rule === 'frame') return answer.id === target.frame.id;
  if (rule === 'model') return answer.id === target.content.id;
  return answer.categoryId === target.content.categoryId;
}
