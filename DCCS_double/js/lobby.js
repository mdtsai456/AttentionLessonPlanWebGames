// 大廳資料來自 shared/require-student.js 的 WebGameAuth：登入的學生與登入時填的「第幾天」（currentDay）。
// resolveCurrentDay 從歷史場次推導 currentDay（見 DCCS_single/SPEC.md 4.13c）。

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

// 施測日以台灣時間（UTC+8）判斷，不使用裝置時區。
const TAIPEI_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
});

function taipeiDateKey(date) {
  return TAIPEI_DATE.format(date);
}

/** 將後端的 "YYYY-MM-DD HH:MM:SS" 格式 UTC naive 時間轉為 Date。 */
function parseUtcTimestamp(value) {
  if (typeof value !== 'string' || !value) return null;
  const date = new Date(`${value.replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * 推導學生今日的 currentDay。
 *
 * 施測日使用台灣時間（UTC+8）。後端儲存 UTC 時間，比較前須轉為台灣時間。
 * 今日已玩過其他遊戲時，沿用當日值。否則使用歷史最大值加 1。沒有記錄時，使用 1。
 *
 * 失敗時拋出錯誤，不使用推測值，避免錯誤的 currentDay 影響研究資料。
 * 由現場人員手動填入數值。
 *
 * @param {{grade: string, caseId: string, school: string, token: string|null}} player
 * @returns {Promise<number>}
 */
export async function resolveCurrentDay(player) {
  if (!player || !player.token) {
    throw new Error('resolveCurrentDay: 缺少登入 token，無法查詢既有場次');
  }

  const url =
    `${window.resolveApiBase()}/students/` +
    `${encodeURIComponent(`${player.grade}_${player.caseId}`)}/sessions` +
    `?school=${encodeURIComponent(player.school)}`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${player.token}` },
  });

  if (!res.ok) {
    throw new Error(`resolveCurrentDay: 查詢場次失敗（HTTP ${res.status}）`);
  }

  const body = await res.json();
  const sessions = Array.isArray(body && body.sessions) ? body.sessions : [];
  if (sessions.length === 0) return 1;

  const todayKey = taipeiDateKey(new Date());
  let maxSeen = 0;
  let todaysDay = null;

  for (const session of sessions) {
    const day = Number(session.currentDay);
    if (!Number.isFinite(day)) continue;
    if (day > maxSeen) maxSeen = day;

    const startedAt = parseUtcTimestamp(session.startTime);
    if (startedAt && taipeiDateKey(startedAt) === todayKey) {
      // 同一施測日的五款遊戲共用 currentDay。取當日的最大值，
      // 避免先前場次的較低錯誤值影響當日結果。
      todaysDay = todaysDay === null ? day : Math.max(todaysDay, day);
    }
  }

  if (todaysDay !== null) return todaysDay;
  return maxSeen + 1;
}

export function returnToLobby() {
  window.location.href = '../Select/index.html';
}
