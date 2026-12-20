// 瀏覽器測試共用：登入資料、離開確認框、報表模擬、成績票檢查。
// 身分要和假後端（server.mjs 的 FIXTURES）一致：student-token 是 G9_S99，student2-token 是 G8_S88。
import { ticketMatches } from './ticket.mjs';

// 欄位同 Home/app.js 的 storeStudentSession（單人登入）。
export const STUDENT = {
  user_role: 'student',
  login_role: 'student',
  game_mode: 'single',
  token: 'student-token',
  student1_token: 'student-token',
  student1_key: 'G9_S99',
  student1_case: 'S99',
  student1_grade: 'G9',
  student1_school: 'TEST',
  student1_day: '3',
  grade: 'G9',
  caseId: 'S99',
  school: 'TEST',
  current_day: '3',
  currentDay: '3',
};

// 雙人登入：第 2 位的課次是 1，和第 1 位不同，測得出各自用自己的課次。
export const DOUBLE = {
  ...STUDENT, game_mode: 'double',
  student2_token: 'student2-token', student2_key: 'G8_S88',
  student2_case: 'S88', student2_grade: 'G8', student2_school: 'TEST', student2_day: '1',
};

// 欄位同 Home/app.js 的 storeTeacherSession。
export const TEACHER = {
  user_role: 'teacher',
  login_role: 'teacher',
  token: 'teacher-token',
  teacher_id: '1',
  teacher_name: '測試',
  teacher_school: 'TEST',
};

/**
 * 在頁面腳本執行前寫入登入資料，不經過 Home（要先裝假時鐘、或一載入就要控制頁面的測試用這個）。
 * target 是 page 或 browser context。API 指向假後端（同源）。
 */
export async function storeSession(target, session) {
  await target.addInitScript((values) => {
    window.API_BASE_URL = `${location.origin}/api`;
    for (const [key, value] of Object.entries(values)) sessionStorage.setItem(key, value);
  }, session);
}

/** 遊戲內的離開確認框（shared/leave-confirm.js）。 */
export function leaveDialog(page) {
  return page.getByRole('dialog', { name: '確定要離開嗎？' });
}

/**
 * 這個課次只完成前半的 stage 3 紀錄。day 要和登入的課次一致：STUDENT 是 3，DOUBLE 的第 2 位是 1。
 * stats 會併進 { stage: 3 }，其他欄位（startTime 等）直接覆寫。
 */
export function firstHalfRecord(gameType, { mode = 'single', day = 3, stats = {}, ...rest } = {}) {
  return {
    gameType, mode, currentDay: day, startTime: '2026-07-01 03:40:00',
    ...rest,
    stats: { stage: 3, ...stats },
  };
}

/**
 * 模擬 GET /api/students/{key}/report：recordsByKey[studentKey] 是該生的 records，沒列到的學生回空陣列。
 * onRequest({ key, authorization }) 在每次查詢時呼叫，用來記下查了誰、帶哪個 token。
 * target 是 page 或 browser context；要在頁面查報表前呼叫，也要在用 route.continue() 的攔截之後呼叫
 * （Playwright 後註冊的 route 先處理，continue 不會再交給先註冊的 route）。
 */
export async function mockReport(target, recordsByKey = {}, onRequest = () => {}) {
  await target.route('**/api/students/*/report*', (route) => {
    const request = route.request();
    const key = decodeURIComponent(new URL(request.url()).pathname.split('/')[3]);
    onRequest({ key, authorization: request.headers().authorization });
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ records: recordsByKey[key] || [] }),
    });
  });
}

/**
 * POST /api/sessions 的本文有沒有本人這一局的成績票（同假後端的檢查）。沒有的話記進 badTickets，
 * 測試結束時檢查應為空：頁面送了沒票的成績，正式後端會退回。
 */
export function checkTicket(body, badTickets) {
  if (!ticketMatches(body)) badTickets.push(body);
}
