// 動物追擊令瀏覽器測試共用工具。靜態檔、登入、成績票與成績由假後端（tests/support/server.mjs）回應。
// Playwright 模擬時鐘加速遊戲時間，使每題 10 秒的流程在數百毫秒內完成。
// 推進模擬時鐘前先用真實時間等頁面的請求回來（GameDriver.tick）：網路不佔遊戲時間，結果不看機器快慢。
// 攔截：學生素材（有給 assetFiles 時）回傳指定清單，素材服務的圖片回測試圖，其他外部請求（例如 Google Fonts）回空內容；
// 成績請求都記下來（sessionPosts），測試可用 routeOverride 改回應，沒改的交給假後端驗票。
// 在頁面注入觀測函式，記錄回饋文字、動物圖片、data-result 與準心的瞄準狀態。
/* global questions, index -- DAT/single.js 的頂層變數，在 page.evaluate 裡讀 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test as base } from '@playwright/test';
import { SITE_ROOT } from '../support/site.mjs';
import { STUDENT, DOUBLE, storeSession, mockReport, checkTicket } from '../support/helpers.mjs';
import { ASSET_ORIGIN } from '../support/csp.mjs';

// 素材服務。後端 /api/assets/me 把素材服務回的相對路徑補成這個網址底下的完整網址。
// 和假後端 CSP 的 img-src 是同一個來源：其他來源的圖會被擋下、讓整輪測試失敗。
export const ASSET_HOST = ASSET_ORIGIN;

// recordResult 設定的單題判定訊息。
export const RESULT_RE = /^(瞄準且答對|正確等待且保持瞄準|漏答|誤按|判斷正確，但準心未對到動物)/;

/**
 * test.extend：openGame(opts) 開一局遊戲（見下方 openGame）；測試結束時檢查每筆成績都帶本人這一局的票。
 * origin 是假後端的網址。
 */
export const test = base.extend({
  origin: async ({ baseURL }, use) => { await use(new URL(baseURL).origin); },
  openGame: async ({ browser, origin }, use) => {
    const sessions = [];
    await use(async (opts) => {
      const session = await openGame(browser, origin, opts);
      sessions.push(session);
      return session;
    });
    for (const session of sessions) assert.deepEqual(session.badTickets, [], '成績都要帶本人這一局的成績票');
  },
});

// 測試用的每幀間隔。遊戲使用時間差 delta 計算，增加間隔可縮短測試時間。
const FRAME_MS = Number(process.env.FRAME_MS || 100);

// 每個頁面還沒回應的請求（trackNetwork）。用頁面當鍵：測試另外建立的 GameDriver 也找得到。
const networks = new WeakMap();
// 一個請求這麼久（真實時間）都沒有結果就不再等它，照舊推時鐘。頁面在測試的路由回應前取消請求時，
// Playwright 不一定送 requestfailed，那個請求就永遠「還沒回應」。測試路由最慢故意延遲 1.5 秒。
const STALL_MS = 3000;
// tick 一次最多等這麼久；只有請求接連不斷、每個都還沒滿 STALL_MS 時才會到。
const NETWORK_WAIT_MS = 15000;

// 記下頁面還沒回應的請求與開始的時間。故意懸置（routeOverride 處理了卻沒回應）的請求用 hang() 排除，
// 那是要讓頁面自己逾時的，tick 不等它。
// 換頁（主框架載入新文件）時丟掉舊文件的請求：舊文件不會再跑，取消時也常沒有 requestfailed
// （例如單人按「進入正式遊戲」那一下送出的 heartbeat）。有主框架的導覽請求才算換頁，同一份文件裡改網址不算。
function trackNetwork(page) {
  const pending = new Map();
  const hung = new WeakSet();
  let navigating = false;
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigating = true;
    pending.set(request, Date.now());
  });
  page.on('requestfinished', (request) => pending.delete(request));
  page.on('requestfailed', (request) => pending.delete(request));
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame() || !navigating) return;
    navigating = false;
    pending.clear();
  });
  const network = {
    hang: (request) => hung.add(request),
    pending: () => [...pending]
      .filter(([request, since]) => !hung.has(request) && Date.now() - since < STALL_MS)
      .map(([request]) => request),
  };
  networks.set(page, network);
  return network;
}

// 包住 route，記下 routeOverride 有沒有回應這個請求（answered()）。
function watchAnswer(route) {
  let answered = false;
  const proxy = new Proxy(route, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      return (...args) => {
        if (['fulfill', 'continue', 'abort', 'fallback'].includes(prop)) answered = true;
        return value.apply(target, args);
      };
    },
  });
  return { route: proxy, answered: () => answered };
}

// 在頁面腳本執行前，注入觀測函式。
function installProbes({ frameMs, realAim, realClock, randomValue }) {
  if (typeof randomValue === 'number') Math.random = () => randomValue;
  // 使用模擬時鐘的 setTimeout 執行 requestAnimationFrame，降低每幀更新頻率。
  if (!realClock) window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), frameMs);
  if (!realClock) window.cancelAnimationFrame = (id) => clearTimeout(id);

  const qa = {
    feedback: [[], []],      // 每位玩家的回饋文字設定記錄。
    questions: [[], []],     // 每位玩家每次出題的題型
    resultMarks: [[], []],   // 動物 data-result 每次設定的非空值：correct／wrong。
    offTarget: [false, false],
  };
  window.__qa = qa;

  const playerOf = (el) => (el.closest('.player-2') ? 1 : 0);
  const is = (el, id) => el.matches?.(`[data-ui="${id}"], #${id}`);

  const textDesc = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
  Object.defineProperty(Node.prototype, 'textContent', {
    configurable: true,
    get() { return textDesc.get.call(this); },
    set(value) {
      if (this.nodeType === 1) {
        if (is(this, 'feedback')) qa.feedback[playerOf(this)].push(String(value));
        if (is(this, 'question-type') && /判斷/.test(value)) qa.questions[playerOf(this)].push(String(value));
      }
      textDesc.set.call(this, value);
    },
  });

  // 準心固定瞄準動物。offTarget 為 true 時，固定未瞄準，使測試結果只取決於作答。
  const rectOf = Element.prototype.getBoundingClientRect;
  if (!realAim) Element.prototype.getBoundingClientRect = function () {
    if (is(this, 'animal') || is(this, 'animal-image')) {
      const p = playerOf(this);
      const root = p === 1 ? document.querySelector('.player-2') : (document.querySelector('.player-1') || document);
      const field = root.querySelector('[data-ui="field"], #field');
      const cross = root.querySelector('[data-ui="crosshair"], #crosshair');
      if (qa.offTarget[p]) return new DOMRect(-9999, -9999, 0, 0);
      if (is(this, 'animal-image')) return rectOf.call(this);
      const f = rectOf.call(field);
      const cx = f.left + parseFloat(cross.style.left || '50') / 100 * f.width;
      const cy = f.top + parseFloat(cross.style.top || '50') / 100 * f.height;
      return new DOMRect(cx - 50, cy - 50, 100, 100);
    }
    return rectOf.call(this);
  };

  // 記錄 data-result 的紅光與綠光值，使用 oldValue 還原設定順序。
  document.addEventListener('readystatechange', () => {
    if (document.readyState !== 'interactive') return;
    document.querySelectorAll('[data-ui="animal"], #animal').forEach((el) => {
      const p = playerOf(el);
      const history = [];
      new MutationObserver((records) => {
        for (const r of records) history.push(r.oldValue ?? '');
        const values = [...history.slice(1), el.dataset.result ?? ''];
        qa.resultMarks[p] = values.filter(Boolean);
      }).observe(el, { attributes: true, attributeFilter: ['data-result'], attributeOldValue: true });
    });
  });
}

/**
 * 開啟遊戲頁面。
 * @param {object} opts
 * @param {'double'|'single'} opts.game
 * @param {'game'|'practice'} opts.mode
 * @param {string[]|((token: string) => string[])|null} opts.assetFiles 學生素材 API 回傳的檔案清單；相對路徑補成 ASSET_HOST 底下的完整網址。
 *   給函式時依登入 token（TOKEN 的值）回傳各玩家的清單。null 表示交給假後端（沒有素材，使用預設的兔、貓、狗與鳥圖片）。
 * @param {{ records: object, onRequest?: Function }} [opts.report] 模擬報表（見 tests/support/helpers.mjs 的 mockReport）；不給就是假後端的「沒有紀錄」。
 * @param {Function} [opts.routeOverride] 每個請求先問它；它處理了（回傳 true）就不再照預設處理。
 */
async function openGame(browser, origin, { game, mode = 'game', assetFiles = null, report, routeOverride, realAim = false, realClock = false, randomValue }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  const pageErrors = [];
  const sessionPosts = [];
  const badTickets = [];
  const blocked = [];
  const assetRequests = [];
  const network = trackNetwork(page);

  // 瀏覽器原生對話框（例如 beforeunload「要離開網站嗎？」）一律記錄後取消；離開流程不應出現任何原生對話框
  const dialogs = [];
  page.on('dialog', (dialog) => { dialogs.push(dialog.type()); dialog.dismiss().catch(() => {}); });
  page.on('pageerror', (err) => { pageErrors.push(err.message); errors.push(`pageerror: ${err.message}`); });
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  const placeholderImage = await readFile(path.join(SITE_ROOT, 'DAT/assets/animals/rabbit.webp'));
  // 假時鐘起點。登入到期時間以假後端回的 expiresIn（剩餘秒數）計算，不受這個日期影響。
  const start = new Date('2026-10-04T09:00:00+08:00').getTime();
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    const pathname = new URL(url).pathname;
    // sentAt 是每次送出當下的裝置時間（#124），重送時一定不同；這裡拿掉，測試才能比對「重送的是同一筆」。
    if (pathname === '/api/sessions' && req.method() === 'POST') {
      const { sentAt, ...body } = req.postDataJSON();
      checkTicket(body, badTickets);
      sessionPosts.push(body);
    }
    if (routeOverride) {
      const watched = watchAnswer(route);
      if (await routeOverride({ route: watched.route, request: req, url, origin, sessionPosts, placeholderImage })) {
        // 處理了卻沒回應：測試故意讓它懸置，等頁面自己逾時。
        if (!watched.answered()) network.hang(req);
        return;
      }
    }
    // 學生素材：後端用登入帳號向素材服務查，回傳完整網址。記下每次帶的 token，確認各玩家用自己的登入查。
    if (pathname === '/api/assets/me') {
      const token = (req.headers().authorization || '').replace(/^Bearer\s+/i, '');
      assetRequests.push(token);
      if (assetFiles === null) return route.continue();
      const files = typeof assetFiles === 'function' ? assetFiles(token) : assetFiles;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ DAT: { assets: { files: (files || []).map((file) => new URL(file, ASSET_HOST).href) } } }),
      });
    }
    // 靜態檔、登入、成績票、成績、報表：假後端。
    if (url.startsWith(`${origin}/`)) return route.continue();
    if (url.startsWith(`${ASSET_HOST}/`)) {
      return route.fulfill({ status: 200, contentType: 'image/webp', body: placeholderImage });
    }
    // 其他外部資源，例如 Google Fonts，回傳空內容，不連線至外部服務。
    blocked.push(url);
    return route.fulfill({ status: 200, body: '' });
  });
  // 報表要在上面的攔截之後註冊才會先處理（route.continue() 不會再交給先註冊的 route）。
  if (report) await mockReport(context, report.records, report.onRequest);

  // 載入前暫停模擬時鐘，之後只使用 runFor 推進，使每次執行流程一致。
  if (!realClock) {
    await page.clock.install({ time: start });
    await page.clock.pauseAt(start + 1000);
  }
  await page.addInitScript(installProbes, { frameMs: FRAME_MS, realAim, realClock, randomValue });
  await storeSession(page, game === 'double' ? DOUBLE : STUDENT);
  const file = game === 'double' ? 'DAT/double.html' : 'DAT/single.html';
  await page.goto(`${origin}/${file}?mode=${mode}`, { waitUntil: 'domcontentloaded' });

  const players = game === 'double' ? [0, 1] : [0];
  const driver = new GameDriver(page, game, players);
  if (realClock) await page.waitForFunction(() => window.__qa.feedback[0].some((t) => /動物身上/.test(t)));
  else {
    // 登入驗證（shared/require-student.js）的 5 秒逾時用頁面的計時器，也就是這裡的模擬時鐘。
    // 先用真實時間等驗證通過，才開始推進模擬時鐘：goto 返回時 /auth/me 的請求事件不一定已經傳到測試這邊，
    // tick 看不到它就照推，10 步驗證就逾時，頁面被導回登入頁（Execution context was destroyed）。
    // 驗證之後的功能腳本、素材清單、報表與圖片，由 waitFor 裡的 tick 等它們回來。
    await page.waitForFunction(() => !!window.WebGameAuth);
    await driver.waitFor(() => window.__qa.feedback[0].some((t) => /動物身上/.test(t)), '遊戲載入完成');
  }
  return { page, context, driver, errors, pageErrors, sessionPosts, badTickets, blocked, dialogs, assetRequests };
}

export class GameDriver {
  constructor(page, game, players) {
    this.page = page;
    this.game = game;
    this.players = players;
    this.keys = game === 'double' ? ['Space', 'Enter'] : ['Space'];
    this.seenQuestions = players.map(() => 0);
    this.seenResults = players.map(() => 0);
    this.seenMarks = players.map(() => 0);
  }

  /**
   * 推進模擬時鐘 ms 毫秒。先用真實時間等頁面的請求回來（故意懸置、換頁前的、超過 STALL_MS 沒結果的不等）。
   * 頁面上等網路的逾時（素材清單、後半局報表、圖片、成績）都用模擬時鐘；以前請求還在路上就照推，
   * CI 慢一點時頁面先走逾時那條路，waitFor 的步數也在約 1 秒的真實時間內用完（「等待逾時：遊戲載入完成」）。
   */
  async tick(ms) {
    const network = networks.get(this.page);
    const deadline = Date.now() + NETWORK_WAIT_MS;
    for (let pending = network ? network.pending() : []; pending.length; pending = network.pending()) {
      if (Date.now() > deadline) throw new Error(`等待請求回應逾時：${pending.map((request) => request.url()).join('、')}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await this.page.clock.runFor(ms);
  }

  // 推進時鐘（tick）並等待條件成立。出現過關畫面時，自動按繼續。
  async waitFor(predicate, label, { stepMs = 500, maxMs = 120000, arg } = {}) {
    for (let t = 0; t <= maxMs; t += stepMs) {
      const done = await this.page.evaluate(({ src, arg }) => {
        if (new Function(`return (${src})`)()(arg)) return true;
        const visible = (el) => el && el.getClientRects().length && !el.disabled && !el.closest('[hidden]');
        for (const sel of ['.shared-stage-clear-btn', '#btn-next-stage', '#mid-continue']) {
          const btn = document.querySelector(sel);
          if (visible(btn)) btn.click();
        }
        return false;
      }, { src: predicate.toString(), arg });
      if (done) return;
      await this.tick(stepMs);
    }
    throw new Error(`等待逾時：${label}`);
  }

  async snapshot() {
    return this.page.evaluate(() => {
      const roots = document.querySelector('.player-1')
        ? [document.querySelector('.player-1'), document.querySelector('.player-2')]
        : [document];
      return roots.map((root) => {
        const q = (id) => root.querySelector(`[data-ui="${id}"], #${id}`);
        return {
          questionType: q('question-type').textContent,
          questionText: q('question-text').textContent,
          questionColor: q('question-text').style.color,
          image: q('animal-image').getAttribute('src'),
          feedback: q('feedback').textContent,
        };
      });
    });
  }

  // 依 DOM 中的題目計算答案。雙人模式未對外提供題目資料。
  async solve(p) {
    if (this.game === 'single') {
      // 單人版的題目是全域變數
      return this.page.evaluate(() => questions[index].answer);
    }
    const snap = (await this.snapshot())[p];
    if (/顏色判斷/.test(snap.questionType)) {
      return this.page.evaluate(({ text, color }) => {
        const hex = window.DatQuestions.COLORS.find((c) => c.name === text)?.code;
        if (!hex) throw new Error(`未知色名 ${text}`);
        const el = document.createElement('span');
        el.style.color = hex;
        return el.style.color === color;
      }, { text: snap.questionText, color: snap.questionColor });
    }
    const m = snap.questionText.match(/^(\d+) ([+−]) (\d+) = (\d+)$/);
    if (!m) throw new Error(`無法解析題目：${snap.questionText}`);
    const actual = m[2] === '+' ? Number(m[1]) + Number(m[3]) : Number(m[1]) - Number(m[3]);
    return actual === Number(m[4]);
  }

  /**
   * 執行一題。actions 依玩家順序指定。
   * 'correct'：正確作答。正確題按鍵，不正確題不按鍵。
   * 'miss'：錯誤作答。正確題漏答，不正確題誤按。
   * 'offTarget'：正確作答，但準心未瞄準動物。
   * 回傳各玩家的判定訊息、紅綠光、動物圖片與判定後的畫面回饋文字。
   */
  async playQuestion(...actions) {
    const { players } = this;
    await this.waitFor(
      (seen) => seen.every((n, p) => window.__qa.questions[p].length > n),
      '下一題出現',
      { arg: this.seenQuestions },
    );
    const questionTypes = await this.page.evaluate(
      (seen) => seen.map((n, p) => window.__qa.questions[p][n]),
      this.seenQuestions,
    );
    this.seenQuestions = this.seenQuestions.map((n) => n + 1);

    for (const p of players) {
      const action = actions[p] ?? 'correct';
      const answer = await this.solve(p);
      if (action === 'offTarget') await this.page.evaluate((i) => { window.__qa.offTarget[i] = true; }, p);
      const press = action === 'miss' ? !answer : answer;
      if (press) await this.page.keyboard.press(this.keys[p]);
    }

    await this.waitFor(
      ({ seen, re }) => seen.every((n, p) => window.__qa.feedback[p].filter((t) => new RegExp(re).test(t)).length > n),
      '判定結果',
      { arg: { seen: this.seenResults, re: RESULT_RE.source } },
    );
    await this.page.evaluate(() => { window.__qa.offTarget = [false, false]; });
    // 換圖前，須等待非同步預載完成。推進 300 ms 不代表 HTTP 請求或圖片解碼已完成。
    await this.tick(300);
    await this.waitFor(() => [...document.querySelectorAll('#animal-image, [data-ui="animal-image"]')]
      .every((img) => img.complete && img.naturalWidth > 0 && img.style.opacity !== '0.2'),
    '動物圖片預載或回退完成', { stepMs: 100, maxMs: 6000 });

    const state = await this.page.evaluate(
      ({ seenResults, seenMarks, re }) => seenResults.map((n, p) => ({
        message: window.__qa.feedback[p].filter((t) => new RegExp(re).test(t))[n],
        mark: window.__qa.resultMarks[p][seenMarks[p]],
        markCount: window.__qa.resultMarks[p].length,
      })),
      { seenResults: this.seenResults, seenMarks: this.seenMarks, re: RESULT_RE.source },
    );
    const snaps = await this.snapshot();
    for (const p of players) {
      const marks = state[p].markCount - this.seenMarks[p];
      if (marks !== 1) throw new Error(`P${p + 1} 這一題的紅綠光應設定 1 次，實際 ${marks} 次`);
    }
    this.seenResults = this.seenResults.map((n) => n + 1);
    this.seenMarks = state.map((s) => s.markCount);
    return players.map((p) => ({
      questionType: questionTypes[p],
      message: state[p].message,
      mark: state[p].mark,
      image: path.basename(snaps[p].image),
      visibleFeedback: snaps[p].feedback,
    }));
  }
}

export function hintFor(remaining) {
  return `（再連續答對 ${remaining} 題變身）`;
}

// 登入的學生：單人與雙人第 1 位是 STUDENT（S99），雙人第 2 位是 DOUBLE 的 student2（S88）。
export { PLAYER1, PLAYER2, leaveDialog, saveFailedDialog as failedDialog, firstHalfRecord } from '../support/helpers.mjs';

// 留在這台電腦、等著補送的成績（shared/score-outbox.js 的 webgame_pending_*）
export function pendingScores(page) {
  return page.evaluate(() => Object.keys(localStorage).sort()
    .filter((key) => key.startsWith('webgame_pending_'))
    .map((key) => JSON.parse(localStorage.getItem(key))));
}

// 推進時鐘（driver.tick：先等請求回來），等到送出的成績有 count 筆（只能在結果畫面這類遊戲不會往下打的時候用）
export async function waitPosts(session, count, maxMs = 30000) {
  for (let t = 0; t <= maxMs; t += 100) {
    if (session.sessionPosts.length >= count) return;
    await session.driver.tick(100);
  }
  throw new Error(`等待逾時：送出 ${count} 筆成績（目前 ${session.sessionPosts.length} 筆）`);
}

// 這一局的成績都存好了：送出前會先留在 localStorage，後端收下才刪（shared/score-outbox.js）
export async function waitSaved(session, count, maxMs = 30000) {
  await waitPosts(session, count, maxMs);
  for (let t = 0; t <= maxMs; t += 100) {
    if ((await pendingScores(session.page)).length === 0) return;
    await session.driver.tick(100);
  }
  throw new Error('等待逾時：成績存好（還留在這台電腦）');
}
