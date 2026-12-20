// 大廳資料來自 shared/require-student.js 的 WebGameAuth：登入的學生與登入時填的「第幾天」（currentDay，見 DCCS_single/SPEC.md 4.13c）。

/**
 * 這次登入的模式與玩家（單人 1 位、雙人 2 位），每位是 WebGameAuth.players() 的一筆：
 * { slot, token, account, currentDay, studentKey, grade, caseId, school }。
 * @returns {{mode: 'single' | 'double', players: Array<object>} | null} 沒有學生登入時回傳 null。
 */
export function readLobbySession() {
  const players = window.WebGameAuth.players();
  if (players.length === 0) return null;
  return { mode: window.WebGameAuth.mode, players };
}

export function returnToLobby() {
  window.location.href = '../Select/index.html';
}
