// E2E 共用：登入狀態與請求記錄。
import { ticketMatches } from "../fake-ticket.mjs";

export const HOME_URL = /\/Home\/index\.html(?:\?.*)?$/;

// 欄位同 Home/app.js 的 storeStudentSession（單人登入）。
export const STUDENT = {
  user_role: "student",
  login_role: "student",
  game_mode: "single",
  token: "student-token",
  student1_token: "student-token",
  student1_key: "G9_S99",
  student1_case: "S99",
  student1_grade: "G9",
  student1_school: "TEST",
  student1_day: "3",
  grade: "G9",
  caseId: "S99",
  school: "TEST",
  current_day: "3",
  currentDay: "3",
};

// 欄位同 Home/app.js 的 storeTeacherSession。
export const TEACHER = {
  user_role: "teacher",
  login_role: "teacher",
  token: "teacher-token",
  teacher_id: "1",
  teacher_name: "測試",
  teacher_school: "TEST",
};

/** 先開啟 Home，再將登入資料寫入 sessionStorage，模擬從 Home 登入後的狀態。 */
export async function loginAs(page, session) {
  const unique = crypto.randomUUID();
  session = { ...session };
  for (const key of ['token', 'student1_token', 'student2_token']) {
    if (session[key]) session[key] += '.' + unique;
  }
  await page.addInitScript(() => { window.API_BASE_URL = location.origin + '/api'; });
  await page.addInitScript(trackPageScripts);
  await page.goto("Home/index.html");
  await page.evaluate((values) => {
    sessionStorage.clear();
    Object.entries(values).forEach(([key, value]) => sessionStorage.setItem(key, value));
  }, session);
}

// 在頁面裡執行（init script）：記下載完的 <script>，給 waitForPageScripts 判斷。
function trackPageScripts() {
  const loaded = new WeakSet();
  // load 不冒泡，要在 capture 階段才收得到。
  document.addEventListener('load', (event) => {
    if (event.target instanceof HTMLScriptElement) loaded.add(event.target);
  }, true);
  window.__e2ePageScriptsLoaded = () => document.documentElement.style.visibility !== 'hidden'
    && !document.querySelector('script[type="application/x-webgame-script"]')
    && [...document.scripts].every((script) => !script.src || loaded.has(script));
}

/**
 * 等 require-student.js 把功能腳本都載完。它驗證通過就先顯示頁面，之後才依序載入遊戲、
 * leave-confirm.js、session-timeout.js 等腳本，最後一支跑完才呼叫 WebGameRuntime.resume()。
 * 所以頁面看得到、或前面某支腳本的函式已經有了，都不代表載完：這時按鍵、滑鼠可能還沒人接，
 * 用預設原因的 WebGameRuntime.pause() 也會被那次 resume() 解除。
 * 本機 /auth/me 通常比 load 事件早回，腳本會延後 load，page.goto 返回時已經載完；
 * CI 忙的時候 /auth/me 可能比 load 晚，page.goto 就在腳本載完前返回。
 * 要先用 loginAs：記錄腳本載入的 init script 由它掛上。
 */
export async function waitForPageScripts(page) {
  await page.waitForFunction(() => {
    if (typeof window.__e2ePageScriptsLoaded !== 'function') throw new Error('要先用 loginAs 才能 waitForPageScripts');
    return window.__e2ePageScriptsLoaded();
  });
}

/**
 * 攔截所有非 GET 請求。/api/sessions 帶本人這一局的成績票（fake-ticket.mjs）回傳模擬的 201，沒有或不符回 400；
 * 拿成績票（/api/sessions/ticket）交給測試伺服器、不記錄；其他請求皆阻止。
 * 回傳陣列記錄每筆請求與 JSON body。
 * 攔截請求會讓 Chrome 停用 bfcache，因此 bfcache 測試不可使用此函式。
 */
export async function recordWrites(page) {
  const writes = [];
  await page.route("**/*", (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.continue();
    if (/\/api\/sessions\/ticket$/.test(request.url())) return route.continue();
    let body = null;
    try {
      body = JSON.parse(request.postData() || "null");
    } catch {}
    writes.push({ method: request.method(), url: request.url(), body, headers: request.headers() });
    if (/\/api\/sessions$/.test(request.url())) {
      if (!ticketMatches(body)) {
        return route.fulfill({ status: 400, contentType: "application/json", body: '{"detail":"成績票無效"}' });
      }
      return route.fulfill({ status: 201, contentType: "application/json", body: '{"sessionId":1}' });
    }
    // 被退回的成績回報（#139）。
    if (/\/api\/sessions\/rejections$/.test(request.url())) {
      return route.fulfill({ status: 201, contentType: "application/json", body: '{"recorded":true}' });
    }
    return route.abort();
  });
  return writes;
}

export const DOUBLE = {
  ...STUDENT, game_mode: 'double',
  student2_token: 'student2-token', student2_key: 'G8_S88',
  student2_case: 'S88', student2_grade: 'G8', student2_school: 'TEST', student2_day: '1',
};

/**
 * 模擬 GET /api/students/{key}/report：recordsByKey[studentKey] 是該生的 records，沒列到的學生回空陣列。
 * 要在 recordWrites 之後呼叫：recordWrites 對 GET 用 route.continue()，會直接送到測試伺服器，
 * 不會再交給先註冊的 route（Playwright 後註冊的 route 先處理）。
 */
export async function mockReport(page, recordsByKey = {}) {
  await page.route("**/api/students/*/report*", (route) => {
    const key = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ records: recordsByKey[key] || [] }),
    });
  });
}

/**
 * 這個課次只完成前半的 stage 3 紀錄。day 要和登入的課次一致：STUDENT 是 3，DOUBLE 的第 2 位是 1。
 * stats 會併進 { stage: 3 }，其他欄位（startTime 等）直接覆寫。
 */
export function firstHalfRecord(gameType, { mode = "single", day = 3, stats = {}, ...rest } = {}) {
  return {
    gameType, mode, currentDay: day, startTime: "2026-07-01T03:40:00Z",
    ...rest,
    stats: { stage: 3, ...stats },
  };
}

/**
 * 老師後台：回傳假的學生名單。每位學生寫成 [grade, caseId, sessionCount, school]；
 * sessionCount 給 undefined 表示後端沒送這個欄位。
 */
export function routeStudents(page, students) {
  return page.route('**/api/me/students', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      students: students.map(([grade, caseId, sessionCount, school = 'TEST']) => ({
        studentKey: `${grade}_${caseId}`, grade, caseId, school, sessionCount,
      })),
    }),
  }));
}

/** 老師後台：讀出學生選單結構：[{ label, options: [文字…] }]，不含第一個提示 option。 */
export function readStudentGroups(page) {
  return page.locator('#student-select').evaluate((select) => [...select.querySelectorAll('optgroup')]
    .map((group) => ({ label: group.label, options: [...group.children].map((option) => option.textContent) })));
}
