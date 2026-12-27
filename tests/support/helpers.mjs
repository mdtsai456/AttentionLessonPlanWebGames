/* global passStage, state -- IM/app.js 的頂層變數與函式，在 page.evaluate 裡讀 */
// 瀏覽器測試共用：登入資料與登入方式、等頁面腳本載完、成績攔截、離開確認框、報表與學生名單模擬、成績票檢查。
// 身分要和假後端（server.mjs 的 FIXTURES）一致：student-token 是 G9_S99，student2-token 是 G8_S88（PLAYER1、PLAYER2）。
/* global session, state -- IM/app.js 的頂層名稱，在 page.evaluate 裡讀 */
import { inflateSync } from 'node:zlib';
import { expect } from '@playwright/test';
import { ticketMatches } from './ticket.mjs';

// 兩位測試學生：假後端（server.mjs 的 FIXTURES）依 token 回的學生編號、年級、個案編號、場域，以及登入的課次。
// 第 2 位的課次是 1，和第 1 位不同，測得出各自用自己的課次。
export const PLAYER1 = { token: 'student-token', key: 'G9_S99', grade: 'G9', caseId: 'S99', school: 'TEST', day: 3 };
export const PLAYER2 = { token: 'student2-token', key: 'G8_S88', grade: 'G8', caseId: 'S88', school: 'TEST', day: 1 };

// 登入身分同 Home/app.js 的 storeStudentSession：只有 token、帳號、第幾天（#186）。
// 年級、個案編號、場域與學生編號由 /auth/me 依 token 回應。
export const STUDENT = {
  role: 'student',
  mode: 'single',
  logins: [{ token: PLAYER1.token, account: 'S0099', currentDay: PLAYER1.day }],
};

export const DOUBLE = {
  role: 'student',
  mode: 'double',
  logins: [...STUDENT.logins, { token: PLAYER2.token, account: 'S0088', currentDay: PLAYER2.day }],
};

// 同 Home/app.js 的 storeTeacherSession。
export const TEACHER = { role: 'teacher', mode: 'teacher', logins: [{ token: 'teacher-token' }] };

export const HOME_URL = /\/Home\/index\.html(?:\?.*)?$/;

/** 第 index 位（0 起算）的登入換掉 changes 裡的欄位，回傳新的身分物件。 */
export function withLogin(identity, index, changes) {
  return { ...identity, logins: identity.logins.map((login, at) => (at === index ? { ...login, ...changes } : login)) };
}

/**
 * 先開啟 Home，再將登入身分寫入 sessionStorage，模擬從 Home 登入後的狀態。
 * identity 是物件時，每個 token 加上這次的編號（後端撤銷 token 不會影響別的測試）；
 * 是字串時原樣寫入（測試壞掉的資料），null 表示沒有登入。
 */
export async function loginAs(page, identity) {
  const unique = crypto.randomUUID();
  if (identity && typeof identity === 'object') {
    identity = { ...identity, logins: (identity.logins || []).map((login) => (
      login && login.token ? { ...login, token: `${login.token}.${unique}` } : login)) };
  }
  const raw = identity == null || typeof identity === 'string' ? identity : JSON.stringify(identity);
  await trackPageScripts(page);
  await page.goto('Home/index.html');
  await page.evaluate((value) => {
    sessionStorage.clear();
    if (value !== null) sessionStorage.setItem('webgame_identity', value);
  }, raw);
}

/** 這個分頁 sessionStorage 裡的登入身分（沒有時是 null）。 */
export function storedIdentity(page) {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem('webgame_identity')));
}

/** 這個分頁登入的 token（第 1 位、第 2 位）；沒有登入時是空陣列。 */
export async function storedTokens(page) {
  const identity = await storedIdentity(page);
  return identity ? identity.logins.map((login) => login.token) : [];
}

/**
 * 之後這個分頁（傳 context 就是之後開的每個分頁）都記下載完的 <script>，waitForPageScripts 才能判斷。
 * loginAs 已經掛好；走真的登入表單、不用 loginAs 的測試在開頁面前自己呼叫。
 */
export async function trackPageScripts(target) {
  await target.addInitScript(recordLoadedScripts);
}

// 在頁面裡執行（init script）：記下載完的 <script>，給 waitForPageScripts 判斷。
function recordLoadedScripts() {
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
 * leave-confirm.js 等腳本，最後一支跑完才呼叫 WebGameRuntime.resume()。
 * 所以頁面看得到、或前面某支腳本的函式已經有了，都不代表載完：這時按鍵、滑鼠可能還沒人接，
 * 用預設原因的 WebGameRuntime.pause() 也會被那次 resume() 解除。
 * 本機 /auth/me 通常比 load 事件早回，腳本會延後 load，page.goto 返回時已經載完；
 * CI 忙的時候 /auth/me 可能比 load 晚，page.goto 就在腳本載完前返回。
 * 要先用 loginAs 或 trackPageScripts：記錄腳本載入的 init script 由它們掛上。
 */
export async function waitForPageScripts(page) {
  await page.waitForFunction(() => {
    if (typeof window.__e2ePageScriptsLoaded !== 'function') throw new Error('要先用 loginAs 或 trackPageScripts 才能 waitForPageScripts');
    return window.__e2ePageScriptsLoaded();
  });
}

/**
 * 攔截所有非 GET 請求。/api/sessions 帶本人這一局的成績票（ticket.mjs）回傳模擬的 201，沒有或不符回 400；
 * 拿成績票（/api/sessions/ticket）交給測試伺服器、不記錄；其他請求皆阻止。
 * 回傳陣列記錄每筆請求與 JSON body。
 * 攔截請求會讓 Chrome 停用 bfcache，因此 bfcache 測試不可使用此函式。
 */
export async function recordWrites(page) {
  const writes = [];
  await page.route('**/*', (route) => {
    const request = route.request();
    if (request.method() === 'GET') return route.continue();
    if (/\/api\/sessions\/ticket$/.test(request.url())) return route.continue();
    let body = null;
    try {
      body = JSON.parse(request.postData() || 'null');
    } catch {}
    writes.push({ method: request.method(), url: request.url(), body, headers: request.headers() });
    if (/\/api\/sessions$/.test(request.url())) {
      if (!ticketMatches(body)) {
        return route.fulfill({ status: 400, contentType: 'application/json', body: '{"detail":"成績票無效"}' });
      }
      return route.fulfill({ status: 201, contentType: 'application/json', body: '{"sessionId":1}' });
    }
    // 被退回的成績回報（#139）。
    if (/\/api\/sessions\/rejections$/.test(request.url())) {
      return route.fulfill({ status: 201, contentType: 'application/json', body: '{"recorded":true}' });
    }
    return route.abort();
  });
  return writes;
}

/**
 * 在頁面腳本執行前寫入登入身分（sessionStorage 的 webgame_identity，見 shared/login-share.js），不經過 Home
 * （要先裝假時鐘、或一載入就要控制頁面的測試用這個）。target 是 page 或 browser context。
 * API 和頁面同源（#198），就是假後端。
 */
export async function storeSession(target, identity) {
  await target.addInitScript((value) => {
    sessionStorage.setItem('webgame_identity', value);
  }, JSON.stringify(identity));
}

/** 遊戲內的離開確認框（shared/leave-confirm.js）。 */
export function leaveDialog(page) {
  return page.getByRole('dialog', { name: '確定要離開嗎？' });
}

/** 存檔沒成功時的「成績還沒存好」（shared/leave-confirm.js 的 saveBeforeLeave）。 */
export function saveFailedDialog(page) {
  return page.getByRole('alertdialog', { name: '成績還沒存好' });
}

/**
 * 這個課次只完成前半的 stage 3 紀錄。day 要和登入的課次一致：PLAYER1.day 是 3，PLAYER2.day 是 1。
 * stats 會併進 { stage: 3 }，其他欄位（startTime 等）直接覆寫。
 */
export function firstHalfRecord(gameType, { mode = 'single', day = 3, stats = {}, ...rest } = {}) {
  return {
    gameType, mode, currentDay: day, startTime: '2026-07-01T03:40:00Z',
    ...rest,
    stats: { stage: 3, ...stats },
  };
}

/**
 * 模擬 GET /api/students/{key}/report：recordsByKey[studentKey] 是該生的 records，沒列到的學生回空陣列。
 * onRequest({ key, authorization, url }) 在每次查詢時呼叫，用來記下查了誰、帶哪個 token；回傳 promise 時等它
 * resolve 才回應（模擬後端很慢）。
 * target 是 page 或 browser context；要在頁面查報表前呼叫，也要在用 route.continue() 的攔截之後呼叫
 * （Playwright 後註冊的 route 先處理，continue 不會再交給先註冊的 route）。
 */
export async function mockReport(target, recordsByKey = {}, onRequest = () => {}) {
  await target.route('**/api/students/*/report*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const key = decodeURIComponent(url.pathname.split('/')[3]);
    await onRequest({ key, authorization: request.headers().authorization, url });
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

/**
 * 遊戲頁入口模組（single.js、double.js）匯出的 players，測試直接呼叫存檔或讀狀態時用：
 *   await (await gamePlayers(page)).evaluate((players) => players[0].save(3));
 * 用頁面實際載入的網址 import，才會拿到同一個模組實例；網址不同會另外載入一份從未開局的 players。
 */
export async function gamePlayers(page) {
  await page.waitForFunction(() => document.querySelector('script[type="module"][src]'));
  return page.evaluateHandle(async () => (await import(document.querySelector('script[type="module"][src]').src)).players);
}

// 每位玩家開局後才有的畫面。submissionId 開局才產生，太早存會送出空的（#257）。
const STARTED = {
  DAT: '[data-ui="field"][data-mode="game"]',
  EFT: '[data-ui="bubble-field"]:has(.bubble)',
  TGame: '.item-left[src]:not(.is-fading)',
};

/** 漂浮泡泡、勇闖迷宮載入完會停在開始畫面：等它出現，按「開始」。 */
export async function pressStart(page) {
  await page.getByRole('button', { name: '開始', exact: true }).click({ timeout: 20_000 });
}

/** 等 DAT、EFT、TGame 的每位玩家都開局：素材載完、查完前半紀錄（最多 5 秒）。回傳 gamePlayers。 */
export async function startedPlayers(page, game, count = 1) {
  if (game !== 'DAT') await pressStart(page);
  await page.waitForFunction(({ selector, count }) => document.querySelectorAll(selector).length === count, { selector: STARTED[game], count }, { timeout: 20_000 });
  return gamePlayers(page);
}

/** 開局後直接存每位玩家的第 3 關（DAT、EFT、TGame、IM），不用真的打完。 */
export async function saveMidStage(page, game, count = 1) {
  if (game !== 'IM') {
    const players = await startedPlayers(page, game, count);
    await players.evaluate((all) => Promise.all(all.map((player) => player.save(3))));
    return;
  }
  await page.waitForFunction(() => typeof state !== 'undefined' && state.playing);
  await page.evaluate(() => {
    // 指令出擊的成績從每關的紀錄算出來：借三筆假紀錄（過、沒過、過，第 3 關結束在現在），組完成績就還原。
    const elapsed = window.WebGameRuntime.now() - state.startedAt;
    const played = state.stageResults;
    state.stageResults = [true, false, true].map((passed, index) => ({
      passed, timeUsage: 1, elapsedMs: Math.round(elapsed * (index + 1) / 3),
    }));
    const saved = session.save(0, 3);
    state.stageResults = played;
    return saved;
  });
}

/** submissionId 的格式。 */
export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** recordWrites 記到的請求裡，送成績的那幾筆。 */
export const sessionsOf = (writes) => writes.filter((request) => /\/api\/sessions$/.test(request.url));

/** 成績本文裡的統計值。name 可以帶遊戲前綴（EFT_stage），也可以不帶（stage）。 */
export const stat = (body, name) => body.data.stats
  .find((item) => item.apiname === name || item.apiname.endsWith(`_${name}`))?.value;

/** recordWrites 記到的成績各送到第幾關。 */
export const stages = (writes) => sessionsOf(writes).map((request) => stat(request.body, 'stage'));

/** 按「離開」，在確認框按「離開」。options 傳給第一次點擊。 */
export async function confirmLeave(page, options) {
  await page.click('#leave-btn', options);
  await leaveDialog(page).getByRole('button', { name: '離開', exact: true }).click();
}

/** 同 confirmLeave，再等回到選遊戲頁。 */
export async function leaveAndConfirm(page, options) {
  await confirmLeave(page, options);
  await page.waitForURL('**/Select/index.html');
}

/** 漂浮泡泡一關 60 秒，最後一題回饋最晚 60.5 秒結束；多留幾秒確保停在過關畫面（雙人是兩人都停）。 */
export const EFT_STAGE_RUN_MS = 65_000;

/** 登入後開漂浮泡泡，等第一題的泡泡出現（雙人是兩邊都出現）。clock：裝假時鐘，用來快轉關卡時間。 */
export async function openEft(page, session, { clock = true } = {}) {
  await loginAs(page, session);
  if (clock) await page.clock.install();
  await page.goto(`EFT/${session.mode}.html`);
  await pressStart(page);
  for (const field of session.mode === 'double' ? ['.player-1 ', '.player-2 '] : ['']) {
    await expect(page.locator(`${field}[data-ui="bubble-field"] .bubble`)).toHaveCount(3);
  }
}

/** 學生單人登入後開指令出擊，等第一關的題目卡。 */
export async function openIm(page) {
  await loginAs(page, STUDENT);
  await page.goto('IM/single.html');
  await page.waitForFunction(() => typeof state !== 'undefined' && state.task && state.rooms.length);
}

/** 指令出擊：按題目卡的「開始」進入這一關。 */
export async function beginImStage(page) {
  // 用鍵盤按「開始」：它和上一關過關畫面的「繼續」在同一個位置，滑鼠接連點這兩顆會被當成連點擋下（shared/tap-guard.js）。
  await page.locator('#start-stage-btn').press('Enter');
  await page.waitForFunction(() => state.stageLive && !state.busy);
}

/** 指令出擊：第 1–3 關都直接過關，停在中場畫面。 */
export async function imToMidway(page) {
  for (let stage = 1; stage <= 3; stage++) {
    await expect(page.locator('#problem-title')).toHaveText(`第 ${stage} 關`);
    await beginImStage(page);
    await page.evaluate(() => passStage());
    if (stage < 3) await page.locator('#stage-continue').click();
  }
  await expect(page.locator('#mid-break')).toBeVisible();
}

/** localStorage 裡 key 開頭是 prefix 的成績（依 key 排序）。 */
export const storedScores = (page, prefix) => page.evaluate((keyPrefix) => Object.keys(localStorage)
  .filter((key) => key.startsWith(keyPrefix)).sort().map((key) => JSON.parse(localStorage.getItem(key))), prefix);

/** 登入後把 entries（key → 成績）放進 localStorage，開選遊戲頁並等載入時的補送結束。 */
export async function openSelectWith(page, session, entries) {
  await loginAs(page, session);
  await page.evaluate((items) => {
    localStorage.clear();
    Object.entries(items).forEach(([key, payload]) => localStorage.setItem(key, JSON.stringify(payload)));
  }, entries);
  await page.goto('Select/index.html');
  await waitForPageScripts(page);
  await page.evaluate(() => window.WebGameOutbox.flush());
}

/** 現在關分頁會不會跳瀏覽器的離開詢問。 */
export const unloadBlocked = (page) => page.evaluate(async () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  // 詢問期間遊戲暫停，瀏覽器的詢問關掉後由一個計時器恢復（leave-confirm.js）：等它跑完，接下來的按鍵才算數。
  await new Promise((resolve) => { (window.WebGameTimers ?? window).setTimeout(resolve, 10); });
  return event.defaultPrevented;
});

/**
 * 跳出離開詢問再留下，遊戲照常繼續。題目出現後作答前跳過的話，那一題不算反應時間（webgame:leave-prompt）。
 * 遊戲內的用程式按「離開」：題目的時間很短，不等滑鼠移過去。
 */
export const LEAVE_PROMPTS = [
  { prompt: '瀏覽器的詢問', askAndStay: async (page) => { if (!(await unloadBlocked(page))) throw new Error('沒有跳出瀏覽器的離開詢問'); } },
  {
    prompt: '遊戲內的確認框',
    askAndStay: async (page) => {
      await page.evaluate(() => document.getElementById('leave-btn').click());
      await leaveDialog(page).getByRole('button', { name: '繼續遊戲', exact: true }).click();
      await leaveDialog(page).waitFor({ state: 'detached' });
    },
  },
];

/** 記下瀏覽器原生的對話框（每次都留在頁面）：確定離開時不可再跳出「離開網站？」。 */
export function watchNativeDialogs(page) {
  const seen = [];
  page.on('dialog', (dialog) => {
    seen.push(dialog.type());
    dialog.dismiss().catch(() => {});
  });
  return seen;
}

/** 第一筆成績回 500（自己記到 writes），之後交給 recordWrites 照常回應。要在 recordWrites 之後呼叫。 */
export async function failFirstSave(page, writes) {
  let calls = 0;
  await page.route('**/api/sessions', async (route) => {
    calls += 1;
    if (calls > 1) return route.fallback();
    const request = route.request();
    writes.push({ method: request.method(), url: request.url(), body: request.postDataJSON(), headers: request.headers() });
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"測試失敗"}' });
  });
}

/**
 * selector 這個元素有沒有把背景圖畫出來：只留它一個元素可見，取四個角落與四邊中點的顏色。
 * 圖有畫出來就不會只有一種顏色；只剩底色（或透明）時八個點都一樣。回傳不重複的顏色。
 */
export async function paintedColors(page, selector) {
  await page.addStyleTag({ content: `*{visibility:hidden!important}${selector}{visibility:visible!important}` });
  const box = await page.locator(selector).first().boundingBox();
  const colors = new Set();
  for (const fx of [0.06, 0.5, 0.94]) {
    for (const fy of [0.06, 0.5, 0.94]) {
      if (fx === 0.5 && fy === 0.5) continue;
      const clip = { x: Math.round(box.x + box.width * fx), y: Math.round(box.y + box.height * fy), width: 1, height: 1 };
      colors.add(pixel(await page.screenshot({ clip })).join(','));
    }
  }
  return [...colors];
}

/** 1×1 的 PNG 截圖裡那個像素的 [r, g, b]：IDAT 解壓縮後跳過開頭的 filter 位元組。 */
function pixel(png) {
  const data = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    if (png.toString('latin1', offset + 4, offset + 8) === 'IDAT') data.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  return [raw[1], raw[2], raw[3]];
}
