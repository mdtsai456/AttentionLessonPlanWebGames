// 測試用的成績開局票（#147）：假後端（server.mjs，以及攔截 /api/sessions 的 helper）發這種票，也只收這種票。
// 真的票是後端 HMAC 簽的（backend/score_ticket.py）；這裡只要「綁學生、遊戲、這一局」的性質一樣。

/** 這位學生、這款遊戲、這一局的票。submissionId 不分大小寫（同後端正規化）。 */
export function fakeTicket({ grade, caseId, school }, game, submissionId) {
  return ['test-ticket', grade, caseId, school, game, String(submissionId).toLowerCase()].join('|');
}

/** POST /api/sessions 的本文帶的是不是這筆成績本人、這一局的票。 */
export function ticketMatches(body) {
  const data = body && body.data;
  if (!data || typeof body.lessonId !== 'string' || typeof body.ticket !== 'string') return false;
  return body.ticket === fakeTicket(data, body.lessonId.split('_').pop(), data.submissionId);
}
