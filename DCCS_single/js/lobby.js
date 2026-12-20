// 大廳資料來自同源的 sessionStorage。currentDay 是登入時填的「第幾天」（見 DCCS_single/SPEC.md 4.13c）。

const KEY_MODE = 'game_mode';

function readKey(key) {
  try {
    return sessionStorage.getItem(key);
  } catch (_err) {
    // 隱私模式下，讀取 sessionStorage 可能拋出錯誤。此時視為沒有大廳資訊。
    return null;
  }
}

export function readStoredCurrentDay() {
  const raw = readKey("current_day");
  const day = Number(raw);
  return Number.isFinite(day) && day >= 1 ? day : null;
}

/**
 * 後端 auth.py 產生的 studentKey 格式為 G1_S03，即 grade_caseId。
 * caseId 可包含底線，因此只使用第一個底線分隔。
 * @param {string | null} studentKey
 * @returns {{grade: string, caseId: string} | null}
 */
function splitStudentKey(studentKey) {
  if (!studentKey) return null;
  const idx = studentKey.indexOf('_');
  if (idx <= 0 || idx === studentKey.length - 1) return null;
  return {
    grade: studentKey.slice(0, idx),
    caseId: studentKey.slice(idx + 1),
  };
}

/**
 * 讀出大廳登入的第 slot 位玩家（1 或 2）。
 * @param {1 | 2} slot
 * @returns {{grade: string, caseId: string, school: string, studentKey: string,
 *            token: string | null} | null}
 */
export function readLobbyPlayer(slot) {
  const studentKey = readKey(`student${slot}_key`);
  const school = readKey(`student${slot}_school`) || (slot === 1 ? readKey("school") : null);
  const grade = readKey(`student${slot}_grade`);
  const caseId = readKey(`student${slot}_case`);
  const parts = splitStudentKey(studentKey);
  const resolvedGrade = grade || (parts && parts.grade);
  const resolvedCase = caseId || (parts && parts.caseId);
  if (!resolvedGrade || !resolvedCase || !school) return null;

  return {
    grade: resolvedGrade,
    caseId: resolvedCase,
    school,
    studentKey: studentKey || `${resolvedGrade}_${resolvedCase}`,
    currentDay: Number(readKey(`student${slot}_day`)) || readStoredCurrentDay(),
    // 單人模式另有共用的 token。雙人模式的第二位玩家僅使用 student2_token。
    token: readKey(`student${slot}_token`) || (slot === 1 ? readKey("token") : null),
  };
}

/**
 * 判斷頁面是否由大廳進入，並回傳該場玩家資料。
 * @returns {{mode: 'single' | 'double',
 *            players: Array<object>} | null} 未由大廳進入時，回傳 null。
 */
export function readLobbySession() {
  const player1 = readLobbyPlayer(1);
  if (!player1) return null;

  const player2 = readLobbyPlayer(2);
  const wantsDouble = readKey(KEY_MODE) === 'double';

  if (wantsDouble && player2) {
    return { mode: 'double', players: [player1, player2] };
  }
  return { mode: 'single', players: [player1] };
}

export function returnToLobby() {
  window.location.href = '../Select/index.html';
}
