// 所有功能頁共用登入驗證。在 head 同步執行，驗證成功後才依序載入功能腳本。
// 登入的到期也只在這裡處理：到期時重新向後端驗證；有操作時送 heartbeat 延長登入。
(function (global) {
  const entry = document.currentScript;
  const root = new URL('../', entry.src);
  const expectedRole = entry.dataset.role || 'student';
  const pageMode = entry.dataset.mode || 'select';
  const nativeTimeout = global.setTimeout.bind(global);
  const nativeClear = global.clearTimeout.bind(global);
  // 原生計時器。這支在 <head> 同步執行，比 game-runtime.js 換掉 setTimeout 早：
  // 網路請求的逾時、遊戲鎖的心跳這些遊戲暫停時也要照走的計時，都用這一份。
  global.WebGameTimers = { setTimeout: nativeTimeout, clearTimeout: nativeClear };
  const realNow = Date.now.bind(Date);
  let authenticated = null;
  // 這個分頁登入用的 token（雙人兩個）。登入失效時要向後端登出它們。
  let loginTokens = [];
  let bootPromise;
  let away = false;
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
    const res = await fetch(global.resolveApiBase() + '/auth/me', {
      headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal,
    });
    if (!res.ok) {
      const error = new Error('驗證失敗');
      error.invalid = res.status === 401 || res.status === 403;
      throw error;
    }
    const receivedAt = realNow();
    const body = await res.json();
    const expires = expiryOf(body, receivedAt);
    if (body.role !== expectedRole || !Number.isFinite(expires) || expires <= realNow()) {
      const error = new Error('登入身分不符或已過期');
      error.invalid = true;
      throw error;
    }
    localExpiry.set(body, expires);
    return body;
  }

  // 優先用 expiresIn（伺服器算的剩餘秒數）加上本機收到回應的時間：expiresAt 是伺服器
  // 時鐘，直接和裝置時鐘比較時，裝置時鐘快幾分鐘就少幾分鐘，快超過 1 小時會一登入就失效。
  function expiryOf(body, receivedAt) {
    if (typeof body.expiresIn === 'number' && Number.isFinite(body.expiresIn)) return receivedAt + body.expiresIn * 1000;
    return Date.parse(body.expiresAt);
  }

  // 本機到期時重新向後端驗證，不直接登出：別的分頁可能已經延長登入。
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
  let lastHeartbeat = 0;
  let heartbeatInFlight = false;

  async function heartbeat(session) {
    heartbeatInFlight = true;
    const controller = new AbortController();
    const timer = nativeTimeout(() => controller.abort(), HEARTBEAT_TIMEOUT_MS);
    try {
      const replies = await Promise.all(session.tokens.map(async (token) => {
        const res = await fetch(global.resolveApiBase() + '/auth/heartbeat', {
          method: 'POST', headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: controller.signal,
        });
        const receivedAt = realNow();
        return { status: res.status, expires: res.ok ? expiryOf(await res.json(), receivedAt) : NaN };
      }));
      if (authenticated !== session) return;
      // 401：登入已失效（例如已達 8 小時上限、或在別處登出）。
      if (replies.some((reply) => reply.status === 401)) { global.WebGameAuth.invalidate(); return; }
      const expires = Math.min(...replies.map((reply) => reply.expires));
      if (expires > realNow()) { expiresAt = expires; armExpiry(); }
    } catch (_err) {
      // 連不上或逾時：不處理，到期時還會再問後端一次。
    } finally {
      nativeClear(timer);
      heartbeatInFlight = false;
    }
  }

  function onActivity() {
    if (!authenticated || checking || heartbeatInFlight || realNow() - lastHeartbeat < HEARTBEAT_INTERVAL_MS) return;
    lastHeartbeat = realNow();
    heartbeat(authenticated);
  }

  function checkStudent(body, slot, mode) {
    const fields = { grade: 'grade', caseId: 'case', school: 'school' };
    for (const [field, suffix] of Object.entries(fields)) {
      const slotValue = sessionStorage.getItem(`student${slot}_${suffix}`);
      const alias = slot === 1 ? sessionStorage.getItem(field) : null;
      const local = slotValue || (mode === 'single' ? alias : null);
      if (!body[field] || local !== body[field] || (alias && alias !== body[field])) throw Object.assign(new Error('學生身分不符'), { invalid: true });
    }
    const key = sessionStorage.getItem(`student${slot}_key`);
    if (key && key !== body.studentKey) throw Object.assign(new Error('學生編號不符'), { invalid: true });
  }

  async function loadScripts() {
    for (const placeholder of document.querySelectorAll('script[type="application/x-webgame-script"]')) {
      const script = document.createElement('script');
      if (placeholder.dataset.type) script.type = placeholder.dataset.type;
      if (placeholder.dataset.src) {
        await new Promise((resolve, reject) => {
          script.onload = resolve;
          script.onerror = reject;
          script.src = placeholder.dataset.src;
          placeholder.replaceWith(script);
        });
      } else {
        script.textContent = placeholder.textContent;
        placeholder.replaceWith(script);
      }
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
      const role = sessionStorage.getItem('user_role');
      const mode = expectedRole === 'teacher' ? 'teacher' : sessionStorage.getItem('game_mode');
      // 學生只能是單人或雙人；teacher 模式只屬於老師頁。
      if (role !== expectedRole || (expectedRole === 'student' && !['single', 'double'].includes(mode))) {
        home(null, false); return;
      }
      const tokens = expectedRole === 'teacher'
        ? [sessionStorage.getItem('token')]
        : mode === 'double'
          ? [sessionStorage.getItem('student1_token'), sessionStorage.getItem('student2_token')]
          : [sessionStorage.getItem('student1_token') || sessionStorage.getItem('token')];
      if (tokens.some((token) => !token)) { home(null, false); return; }
      loginTokens = tokens;
      const bodies = await Promise.race([
        Promise.all(tokens.map((token) => identity(token, controller.signal))),
        new Promise((_, reject) => { timeout = nativeTimeout(() => { controller.abort(); reject(new Error('驗證連線逾時')); }, 5000); }),
      ]);
      nativeClear(timeout);
      if (attempt !== generation) return;
      if (expectedRole === 'student') bodies.forEach((body, index) => checkStudent(body, index + 1, mode));
      const signature = JSON.stringify({ mode, tokens, bodies: bodies.map(({ expiresAt, expiresIn, ...body }) => body) });
      if (authenticated && authenticated.signature !== signature) { home(null, false); return; }
      if (expectedRole === 'student' && pageMode !== 'select' && mode !== pageMode) {
        const target = entry.dataset.doubleRedirect && mode === 'double'
          ? new URL(entry.dataset.doubleRedirect, global.location.href)
          : new URL('Select/index.html', root);
        global.location.replace(target.href); return;
      }
      authenticated = { signature, mode, tokens, bodies };
      global.WebGameAuth = {
        get active() { return !checking && !!authenticated && document.documentElement.style.visibility !== 'hidden'; },
        get session() { return authenticated; },
        /** 後端回 401（登入已失效）時呼叫。每支 API 都走這裡（shared/api.js 的 checkLogin）。 */
        invalidate() { authenticated = null; home('expired', true); },
        revalidate: () => validate('expiry'),
        /** 這組登入在本機時鐘的到期時間（毫秒）。heartbeat 會延長它。 */
        get expiresAt() { return expiresAt; },
      };
      expiresAt = Math.min(...bodies.map((body) => localExpiry.get(body)));
      armExpiry();
      if (expectedRole === 'teacher') {
        sessionStorage.setItem('teacher_id', String(bodies[0].teacherId));
        sessionStorage.setItem('teacher_name', bodies[0].teacherName);
        sessionStorage.setItem('teacher_school', bodies[0].school);
      }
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
      checking = false;
    }
  }

  hide();
  for (const name of ['keydown', 'keyup', 'click', 'pointerdown', 'pointerup', 'touchstart', 'submit']) {
    global.addEventListener(name, (event) => {
      if (document.documentElement.inert) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
  }
  // capture：捲動事件不會冒泡。掛在上面的輸入攔截之後：驗證中（inert）被攔下的操作不算。
  ACTIVITY_EVENTS.forEach((name) => global.addEventListener(name, onActivity, { capture: true, passive: true }));
  global.addEventListener('pagehide', () => { away = true; hide(); });
  global.addEventListener('pageshow', (event) => { away = false; if (event.persisted) validate(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', validate, { once: true });
  else validate();
})(window);
