// 所有功能頁共用登入驗證。在 head 同步執行，驗證成功後才依序載入功能腳本。
// 登入的到期也只在這裡處理：到期時重新向後端驗證；有操作時送 heartbeat 延長登入。
// 頁面要知道誰登入了，一律讀這裡的 WebGameAuth（players()、teacher()、mode），不直接讀 sessionStorage。
(function (global) {
  const entry = document.currentScript;
  const root = new URL('../', entry.src);
  const expectedRole = entry.dataset.role || 'student';
  const pageMode = entry.dataset.mode || 'select';
  // 遊戲頁的代號（DAT、DCCS…），api.js 拿成績票、game-lock.js 取遊戲鎖時讀。
  // 寫在這支的 data-game，不用行內 <script>：CSP 只准執行本站的 .js 檔（backend/csp.py）。
  if (entry.dataset.game) global.WEBGAME_GAME_ID = entry.dataset.game;
  const nativeTimeout = global.setTimeout.bind(global);
  const nativeClear = global.clearTimeout.bind(global);
  // 原生計時器。這支在 <head> 同步執行，比 game-runtime.js 換掉 setTimeout 早：
  // 網路請求的逾時、遊戲鎖的心跳這些遊戲暫停時也要照走的計時，都用這一份。
  global.WebGameTimers = {
    setTimeout: nativeTimeout,
    clearTimeout: nativeClear,
    /** promise 最多等 ms 毫秒，逾時回 fallback。 */
    within(promise, ms, fallback = null) {
      let timer;
      const expired = new Promise((resolve) => { timer = nativeTimeout(() => resolve(fallback), ms); });
      return Promise.race([promise, expired]).finally(() => nativeClear(timer));
    },
  };
  const realNow = Date.now.bind(Date);
  let authenticated = null;
  // 這個分頁登入用的 token（雙人兩個）。登入失效時要向後端登出它們。
  let loginTokens = [];
  let bootPromise;
  let away = false;
  // 從上一頁（bfcache）回來、還在等重新驗證。
  let restoring = false;
  let checking = false;
  let generation = 0;
  let expiryTimer;
  // 這組登入在本機時鐘的到期時間（雙人取較早的）。
  let expiresAt = NaN;
  // 到期計時每次最多等這麼久就對一次裝置時間（見 armExpiry）。
  const EXPIRY_CHECK_MS = 15 * 1000;
  // 每個 /auth/me 回應換算成本機時鐘的到期時間（不放進 body，避免影響身分比對）。
  const localExpiry = new WeakMap();

  function hide() {
    document.documentElement.style.visibility = 'hidden';
    document.documentElement.inert = true;
    if (global.WebGameRuntime) global.WebGameRuntime.pause();
  }

  function home(reason, clear) {
    hide();
    if (clear) {
      // 登入已失效（後端回 401）：向後端登出這組登入的每個 token（雙人時另一位的可能還有效），
      // 刪掉共用的登入副本，其他分頁也一起回登入頁。
      loginTokens.forEach(global.WebGameLogin.revoke);
      global.WebGameLogin.forget();
      sessionStorage.clear();
    }
    const url = new URL('Home/index.html', root);
    if (reason) url.searchParams.set('auth', reason);
    global.location.replace(url.href);
  }

  async function identity(token, signal) {
    const res = await fetch('/api/auth/me', {
      headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal,
    });
    if (!res.ok) {
      const error = new Error('驗證失敗');
      // 只有 401 是後端說登入失效；其他狀態（閘道的 403、5xx）當成連不上，不清掉登入。
      error.invalid = res.status === 401;
      throw error;
    }
    const receivedAt = realNow();
    const body = await res.json();
    // 用伺服器算的剩餘秒數加上本機收到回應的時間：不和伺服器時鐘的 expiresAt 比，裝置時鐘快慢不影響。
    const expires = receivedAt + body.expiresIn * 1000;
    if (body.role !== expectedRole || !Number.isFinite(expires) || expires <= realNow()) {
      const error = new Error('登入身分不符或已過期');
      error.invalid = true;
      throw error;
    }
    localExpiry.set(body, expires);
    return body;
  }

  // 本機到期時重新向後端驗證，不直接登出：heartbeat 或別的分頁可能已經延長登入。
  // 後端說已失效（401）時，validate 會清除登入並回 Home。
  // 分段等，每次最多 EXPIRY_CHECK_MS 就對一次裝置時間：電腦睡眠時計時器也停，一次排到到期那一刻的話，
  // 睡多久就晚多久才發現已到期。
  function armExpiry() {
    nativeClear(expiryTimer);
    const remaining = expiresAt - realNow();
    if (remaining <= 0) { validate('expiry'); return; }
    expiryTimer = nativeTimeout(armExpiry, Math.min(EXPIRY_CHECK_MS, remaining));
  }

  // 有操作時延長登入：最多每分鐘送一次 /auth/heartbeat（雙人兩個 token 都送），依回應的剩餘秒數重排到期。
  // 沒有操作就不送：閒置 30 分鐘後後端讓登入失效，到期計時重新驗證時收到 401，回登入頁。
  const HEARTBEAT_INTERVAL_MS = 60 * 1000;
  // 卡住的 heartbeat 最多等這麼久：一直等的話之後都不會再送，登入就不會再延長。
  const HEARTBEAT_TIMEOUT_MS = 15 * 1000;
  const ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'pointermove', 'touchstart', 'wheel', 'scroll'];
  // 用 performance.now()：裝置時鐘被往回調時，Date.now() 算出來的間隔是負的，會一直不送。
  let lastHeartbeat = -Infinity;
  let heartbeatInFlight = false;

  async function heartbeat(session) {
    heartbeatInFlight = true;
    const controller = new AbortController();
    const timer = nativeTimeout(() => controller.abort(), HEARTBEAT_TIMEOUT_MS);
    try {
      const replies = await Promise.all(session.tokens.map(async (token) => {
        const res = await fetch('/api/auth/heartbeat', {
          method: 'POST', headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: controller.signal,
        });
        const receivedAt = realNow();
        return { status: res.status, expires: res.ok ? receivedAt + (await res.json()).expiresIn * 1000 : NaN };
      }));
      if (authenticated !== session) return;
      // 401：登入已失效（例如已達 8 小時上限、或在別處登出）。
      if (replies.some((reply) => reply.status === 401)) { global.WebGameAuth.invalidate(); return; }
      const expires = Math.min(...replies.map((reply) => reply.expires));
      if (expires > realNow()) { expiresAt = expires; armExpiry(); }
    } catch {
      // 連不上或逾時：不處理，到期時還會再問後端一次。
    } finally {
      nativeClear(timer);
      heartbeatInFlight = false;
    }
  }

  function onActivity() {
    if (!authenticated || checking || heartbeatInFlight || performance.now() - lastHeartbeat < HEARTBEAT_INTERVAL_MS) return;
    lastHeartbeat = performance.now();
    heartbeat(authenticated);
  }

  /**
   * 這個分頁有登入時，一邊向後端驗證、一邊平行下載全部功能腳本與開局的圖，不必多等驗證那一趟來回。
   * 只下載不執行：驗證通過才由 loadScripts 照順序執行。沒有登入或登入的模式不符時，一支都不下載。
   */
  let preloaded = false;
  // 提前下載的圖（完整網址 → Image），由 image-wait.js 接手等它載完或重試。
  const earlyImages = new Map();
  global.WebGameEarlyImages = earlyImages;
  function preloadScripts() {
    if (preloaded) return;
    preloaded = true;
    const preload = (rel, href) => {
      const link = document.createElement('link');
      link.rel = rel;
      if (rel === 'preload') link.as = 'script';
      link.href = href;
      document.head.append(link);
    };
    for (const { dataset } of document.querySelectorAll('script[type="application/x-webgame-script"]')) {
      preload(dataset.type === 'module' ? 'modulepreload' : 'preload', dataset.src);
      // module 裡 import 的檔案：瀏覽器要下載完上一層才知道有下一層，所以列在 data-imports 一起抓。
      dataset.imports?.split(' ').forEach((href) => preload('modulepreload', href));
      // 每次開局都要的圖。不列的話，要等腳本全部執行到一半才開始下載。
      // 不用 <link rel="preload">：那種請求卡住時放不掉，image-wait.js 的重試會一直接到同一個卡住的請求。
      dataset.images?.trim().split(/\s+/).forEach((href) => {
        const image = new Image();
        image.fetchPriority = 'low'; // 頻寬不夠時先下載腳本
        image.src = href;
        earlyImages.set(image.src, image);
      });
    }
  }

  async function loadScripts() {
    for (const placeholder of document.querySelectorAll('script[type="application/x-webgame-script"]')) {
      const script = document.createElement('script');
      if (placeholder.dataset.type) script.type = placeholder.dataset.type;
      // 一定是 data-src 的檔案：CSP 不執行行內 script（backend/csp.py）。
      await new Promise((resolve, reject) => {
        script.onload = resolve;
        // data-optional：只用來加速的腳本，載不到就跳過，不把已經能用的頁面導回 Home。
        script.onerror = 'optional' in placeholder.dataset ? resolve : reject;
        script.src = placeholder.dataset.src;
        placeholder.replaceWith(script);
      });
      // 腳本載入中又重新驗證（例如登入剛好到期）或離開頁面時，hide() 當下可能還沒有
      // game-runtime.js 可以暫停；它這時才載完就補上暫停，不然驗證還沒完成遊戲就開局在跑。
      // 恢復照舊交給那次驗證完成時的 resume()（#55）。
      if (document.documentElement.style.visibility === 'hidden' && global.WebGameRuntime) global.WebGameRuntime.pause();
    }
  }

  // 到期重新驗證時連不上後端：隔這麼久再問一次，不因為暫時斷線就登出。
  const OFFLINE_RETRY_MS = 30 * 1000;
  let offlineRetry = null;

  /**
   * reason 是 'expiry' 時表示本機到期的重新驗證（頁面已經驗證過、學生可能正在玩）。
   * 這時連不上後端或逾時不導回 Home：遊戲玩到一半被導走，這一關就沒了。恢復頁面，30 秒後再問；
   * 登入真的失效時，後端一回 401 就照常清掉登入回 Home。
   * 首次載入與從 bfcache 返回（不帶 reason）連不上時仍導回 Home，不顯示沒驗證過的頁面。
   */
  async function validate(reason) {
    nativeClear(offlineRetry);
    hide();
    if (checking) return;
    checking = true;
    const attempt = ++generation;
    const controller = new AbortController();
    // Promise.race 涵蓋 body 的讀取。逾時後到達的回應不可恢復頁面。
    let timeout;
    try {
      // Home 登入時存的身分（shared/login-share.js）。學生只能是單人（1 位）或雙人（2 位）；
      // teacher 模式只屬於老師頁。
      const login = global.WebGameLogin.identity();
      const mode = login && login.mode;
      const players = { single: 1, double: 2, teacher: 1 }[mode];
      if (!login || login.role !== expectedRole || (mode === 'teacher') !== (expectedRole === 'teacher')
        || login.logins.length !== players) {
        home(null, false); return;
      }
      const tokens = login.logins.map((item) => item && item.token);
      if (tokens.some((token) => !token)) { home(null, false); return; }
      loginTokens = tokens;
      const wrongMode = expectedRole === 'student' && pageMode !== 'select' && mode !== pageMode;
      // 驗證先送出，再排下載：頁面能不能顯示等的是驗證，不能排在幾十個檔案後面。
      const identities = Promise.all(tokens.map((token) => identity(token, controller.signal)));
      if (!wrongMode) preloadScripts();
      const bodies = await Promise.race([
        identities,
        new Promise((_, reject) => { timeout = nativeTimeout(() => { controller.abort(); reject(new Error('驗證連線逾時')); }, 5000); }),
      ]);
      nativeClear(timeout);
      const signature = JSON.stringify({ login, bodies: bodies.map(({ expiresAt, expiresIn, ...body }) => body) });
      if (authenticated && authenticated.signature !== signature) { home(null, false); return; }
      if (wrongMode) {
        global.location.replace(new URL('Select/index.html', root).href); return;
      }
      authenticated = { signature, mode, tokens, logins: login.logins, bodies };
      // 說明頁兩種模式共用，依這個屬性只顯示這個模式的操作說明（shared/tutorial.css）。
      document.documentElement.dataset.gameMode = mode;
      expiresAt = Math.min(...bodies.map((body) => localExpiry.get(body)));
      armExpiry();
      // 首次載入時，可使用已驗證的登入狀態。從 bfcache 返回時，須等待驗證完成。
      checking = false;
      document.documentElement.style.visibility = '';
      document.documentElement.inert = false;
      if (!bootPromise) bootPromise = loadScripts();
      await bootPromise;
      if (away) { hide(); return; }
      // 等腳本時頁面離開又從 bfcache 回來，新的驗證已經開始：交給它在驗證完成後恢復，
      // 不然腳本載完時遊戲就在驗證中繼續跑。
      if (attempt !== generation) return;
      if (global.WebGameRuntime) global.WebGameRuntime.resume();
      if (restoring) {
        restoring = false;
        global.dispatchEvent(new Event('webgame:restored'));
      }
    } catch (error) {
      controller.abort();
      if (reason === 'expiry' && authenticated && !error.invalid && attempt === generation) {
        checking = false;
        offlineRetry = nativeTimeout(() => validate('expiry'), OFFLINE_RETRY_MS);
        if (away) return;
        document.documentElement.style.visibility = '';
        document.documentElement.inert = false;
        if (global.WebGameRuntime) global.WebGameRuntime.resume();
        return;
      }
      home(error.invalid ? 'expired' : 'retry', Boolean(error.invalid));
    } finally {
      nativeClear(timeout);
      // 等腳本時新的驗證已經開始的話，checking 是它的。
      if (attempt === generation) checking = false;
    }
  }

  global.WebGameAuth = {
    get active() { return !checking && !!authenticated && document.documentElement.style.visibility !== 'hidden'; },
    /** 這個分頁還有沒有登入。登出、登入失效或被別的分頁登出時會先清空 sessionStorage，之後就是 false。 */
    get signedIn() { return global.WebGameLogin.identity() !== null; },
    /** 'single'、'double' 或 'teacher'；驗證完成前是 null。 */
    get mode() { return authenticated ? authenticated.mode : null; },
    /**
     * 學生頁：每位玩家（單人 1 位、雙人 2 位）的登入與後端給的身分。
     * token、account（登入帳號）、currentDay（登入時填的第幾天）是登入時存的；
     * studentKey、grade、caseId、school 來自 /auth/me。驗證完成前、老師頁是空陣列。
     */
    players() {
      if (!authenticated || expectedRole !== 'student') return [];
      return authenticated.logins.map((login, index) => {
        const body = authenticated.bodies[index];
        return {
          slot: index + 1, token: login.token, account: login.account, currentDay: login.currentDay,
          studentKey: body.studentKey, grade: body.grade, caseId: body.caseId, school: body.school,
        };
      });
    },
    /** 老師頁：{ token, teacherId, teacherName, school }（後三個來自 /auth/me）。驗證完成前、學生頁是 null。 */
    teacher() {
      if (!authenticated || expectedRole !== 'teacher') return null;
      const body = authenticated.bodies[0];
      return { token: authenticated.tokens[0], teacherId: body.teacherId, teacherName: body.teacherName, school: body.school };
    },
    /** 後端回 401（登入已失效）時呼叫。每支 API 都走這裡（shared/api.js 的 authFetch）。 */
    invalidate() { authenticated = null; home('expired', true); },
    revalidate: () => validate('expiry'),
    /** 這組登入在本機時鐘的到期時間（毫秒）。heartbeat 會延長它。 */
    get expiresAt() { return expiresAt; },
  };

  hide();
  for (const name of ['keydown', 'keyup', 'click', 'pointerdown', 'pointerup', 'touchstart', 'submit']) {
    global.addEventListener(name, (event) => {
      if (document.documentElement.inert) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
  }
  // capture：捲動事件不會冒泡。掛在上面的輸入攔截之後：驗證中（inert）被攔下的操作不算。
  ACTIVITY_EVENTS.forEach((name) => global.addEventListener(name, onActivity, { capture: true, passive: true }));
  global.addEventListener('pagehide', () => { away = true; hide(); });
  // pageshow 當下還沒重新驗證，players() 不能用來送成績；要向後端讀寫的頁面等驗證通過才發的 webgame:restored。
  global.addEventListener('pageshow', (event) => {
    away = false;
    if (!event.persisted) return;
    restoring = true;
    validate();
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', validate, { once: true });
  else validate();
})(window);
