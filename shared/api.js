// Home / Select / Teacher_platform 共用的登入、查詢與遊戲進度。後端位址見 api-base.js。
(function (global) {
  /** 五款遊戲的固定清單。id 對應資料夾與後端欄位，name 用於畫面顯示。 */
  const GAMES = [
    { id: "DCCS", name: "賽道攔截" },
    { id: "DAT", name: "動物追擊令" },
    { id: "EFT", name: "漂浮泡泡" },
    { id: "TGame", name: "勇闖迷宮" },
    { id: "InstructionGame", name: "指令出擊" },
  ];

  /** 進度只接受這三個值。 */
  const PROGRESS_STEPS = [0, 50, 100];

  async function postJson(path, body) {
    return fetch(`${global.resolveApiBase()}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  const BAD_LOGIN_FORMAT = "登入伺服器回應格式錯誤，請稍後再試";

  /** 讀錯誤回應的 JSON；不是 JSON 時回傳 null。 */
  async function readJson(res) {
    try {
      return await res.json();
    } catch (_err) {
      return null;
    }
  }

  function detailOf(body) {
    const detail = body && body.detail;
    return typeof detail === "string" && detail ? detail : null;
  }

  /**
   * 登入失敗（401 以外）要拋出的錯誤。429 表示密碼錯太多次、暫停登入，顯示後端給的訊息。
   * 503 帶 detail 時是同時登入的人太多（後端沒有核對密碼），400 帶 detail 時是請求本身不對
   * （例如雙人登入兩格同一個帳號），也顯示後端訊息；沒有 detail 的 503（例如轉送主機回的）
   * 照一般伺服器錯誤處理。contact 指定非 5xx 錯誤時的聯絡對象。老師登入失敗時，不提示聯絡老師。
   */
  function loginFailure(status, detail, contact) {
    if (status === 429) return new Error(detail || "密碼錯誤次數太多，請稍後再試");
    if ((status === 503 || status === 400) && detail) return new Error(detail);
    return new Error(
      status >= 500
        ? `登入伺服器發生錯誤（HTTP ${status}），請稍後再試`
        : `登入失敗（HTTP ${status}），請聯絡${contact}`
    );
  }

  /** 讀 2xx 登入回應的 JSON。讀取時斷線保留原本的 TypeError，讓畫面顯示「後端連不上」。 */
  async function readLoginBody(res) {
    try {
      return await res.json();
    } catch (err) {
      if (err && err.name === "TypeError") throw err;
      throw new Error(BAD_LOGIN_FORMAT);
    }
  }

  // 2xx 回應未包含 token 時，視為登入失敗。例如代理伺服器回傳 {}，或 API 位址錯誤。
  function hasToken(data) {
    return Boolean(data) && typeof data.token === "string" && Boolean(data.token);
  }

  /**
   * 401 回應表示帳號或密碼錯誤，回傳 null。其他失敗拋出 Error（見 loginFailure）。
   * 同帳號在別處登入時，新登入直接接手（見 backend/docs/adr/0005-block-duplicate-login.md），不會回 409。
   */
  async function readLoginResponse(res, contact) {
    if (res.status === 401) return null;
    if (!res.ok) throw loginFailure(res.status, detailOf(await readJson(res)), contact);
    const data = await readLoginBody(res);
    if (!hasToken(data)) throw new Error(BAD_LOGIN_FORMAT);
    return data;
  }

  async function loginStudent(account, password) {
    const res = await postJson("/auth/student/login", { account, password });
    return readLoginResponse(res, "老師或管理者");
  }

  /**
   * 雙人登入（issue #138）：兩位一起送，後端兩位都核對通過才一起接手登入；
   * 任一位失敗，兩位原本在別處的登入都不受影響。first、second 是 { account, password }。
   * 成功回傳 { students: [學生 1 的登入結果, 學生 2 的登入結果] }。
   * 帳號或密碼錯（401）回傳 { wrongPlayer }：1 或 2，後端沒說是哪一位時是 0。
   * 其他失敗拋出 Error（見 loginFailure），err.player 同 wrongPlayer。
   */
  async function loginStudentPair(first, second) {
    const res = await postJson("/auth/student/pair-login", {
      students: [first, second].map(({ account, password }) => ({ account, password })),
    });
    if (!res.ok) {
      const body = await readJson(res);
      const player = body && (body.player === 1 || body.player === 2) ? body.player : 0;
      if (res.status === 401) return { wrongPlayer: player };
      const err = loginFailure(res.status, detailOf(body), "老師或管理者");
      err.player = player;
      throw err;
    }
    const data = await readLoginBody(res);
    const students = data && Array.isArray(data.students) ? data.students : [];
    if (students.length !== 2 || !students.every(hasToken)) throw new Error(BAD_LOGIN_FORMAT);
    return { students };
  }

  async function loginTeacher(account, password) {
    const res = await postJson("/auth/teacher/login", { account, password });
    return readLoginResponse(res, "管理者");
  }

  async function authGet(path, token) {
    const res = await fetch(`${global.resolveApiBase()}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.status === 401 && global.WebGameSession) {
      global.WebGameSession.expireSession(true);
    }
    return res;
  }

  /** 帶登入 token 的 POST，沒有內容。401 的處理和 authGet 相同。 */
  async function authPost(path, token) {
    const res = await fetch(`${global.resolveApiBase()}${path}`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.status === 401 && global.WebGameSession) {
      global.WebGameSession.expireSession(true);
    }
    return res;
  }

  async function logout(token) {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    try {
      // keepalive 讓登出請求在導向頁面或關閉分頁後，仍可送至後端。
      await fetch(`${global.resolveApiBase()}/auth/logout`, {
        method: "POST",
        headers,
        keepalive: true,
      });
    } catch (_err) {
      // 後端登出失敗時，仍清除本機登入狀態。
    }
  }

  /**
   * 取得這個分頁 sessionStorage 中的登入 token，加上其他分頁共用的登入（login-share.js），
   * 移除空值與重複值。登入新帳號前全部登出，一個瀏覽器只保留一組登入。
   */
  function storedTokens() {
    const shared = global.WebGameLogin ? global.WebGameLogin.sharedTokens() : [];
    return [
      sessionStorage.getItem("student1_token"),
      sessionStorage.getItem("student2_token"),
      sessionStorage.getItem("token"),
      ...shared,
    ].filter((value, index, list) => value && list.indexOf(value) === index);
  }

  async function logoutAll() {
    await Promise.all(storedTokens().map((token) => logout(token)));
  }

  /** 手錶專心判定回傳 1 或 0。1 表示專心。失敗時回傳 0，不阻止畫面顯示。 */
  async function fetchAttention(token) {
    if (!token) return 0;
    try {
      const res = await authGet("/attention/me", token);
      if (!res.ok) return 0;
      const body = await res.json();
      return body && body.result === 1 ? 1 : 0;
    } catch (_err) {
      return 0;
    }
  }

  /** 學生素材清單最多等這麼久（後端呼叫素材服務的上限是 3 秒）。 */
  const ASSET_TIMEOUT_MS = 5000;

  function httpUrls(files) {
    if (!Array.isArray(files)) return [];
    return files.flatMap((file) => {
      if (typeof file !== "string" || !file.trim()) return [];
      try {
        const url = new URL(file.trim());
        return ["http:", "https:"].includes(url.protocol) && url.host ? [url.href] : [];
      } catch (_err) {
        return [];
      }
    });
  }

  /**
   * 老師在素材服務替學生上傳的圖（動物追擊令、漂浮泡泡共用）。後端 /assets/me 用這位玩家的
   * 登入帳號查，回傳完整網址。沒登入、失敗或逾時都回空清單，遊戲改用內建圖片。
   * game："DAT" 或 "EFT"；player：1，或雙人的第二位 2。
   * 回傳 { files, fallback }。fallback 記進成績（shared/assets-used.js，#154）：
   * 逾時是 asset-timeout；沒 token、連不上、回錯誤、回應壞掉或後端說素材服務沒回應
   * （available: false）是 asset-unavailable；查成功是 null（老師沒上傳也是 null）。
   */
  async function fetchAssets(game, { player = 1, timeoutMs = ASSET_TIMEOUT_MS } = {}) {
    const unavailable = { files: [], fallback: "asset-unavailable" };
    const auth = global.WebGameAuth;
    const token = auth && auth.session && auth.session.tokens ? auth.session.tokens[player - 1] : "";
    if (!token) return unavailable;
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((resolve) => {
      timer = global.setTimeout(() => {
        resolve({ files: [], fallback: "asset-timeout" });
        controller.abort();
      }, timeoutMs);
    });
    const request = (async () => {
      try {
        const res = await fetch(`${global.resolveApiBase()}/assets/me`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (res.status === 401) auth.invalidate();
        if (!res.ok) return unavailable;
        const body = await res.json();
        if (!body || typeof body !== "object" || body.available === false) return unavailable;
        return { files: httpUrls(body[game] && body[game].assets && body[game].assets.files), fallback: null };
      } catch (_err) {
        return unavailable;
      }
    })();
    try {
      return await Promise.race([request, deadline]);
    } finally {
      global.clearTimeout(timer);
    }
  }

  /** 只要清單、不管原因時用（同 fetchAssets 的 files）。 */
  async function fetchAssetFiles(game, options) {
    return (await fetchAssets(game, options)).files;
  }

  function mapGameId(gameType) {
    if (gameType === "IM" || gameType === "InstructionGame") {
      return "InstructionGame";
    }
    return gameType;
  }

  /** 中場返回時，五款遊戲完成前 3 關的進度皆為 50%，完成 6 關為 100%。 */
  function progressFromRecord(gameId, record) {
    const stage = record && record.stats ? Number(record.stats.stage) : NaN;
    if (!Number.isFinite(stage)) return 100;
    if (stage <= 3) return 50;
    return 100;
  }

  /** 各遊戲都是 0 的進度表。選遊戲頁在報表回來前先用它畫出骨架。 */
  function emptyProgress(games = GAMES) {
    return Object.fromEntries(games.map((game) => [game.id, 0]));
  }

  /** 某一天各遊戲的進度。沒玩過的遊戲為 0，同一款取最高的一筆。 */
  function dayProgress(records, day, games = GAMES) {
    const progress = emptyProgress(games);
    records.forEach((record) => {
      if (Number(record.currentDay) !== Number(day)) return;
      const gameId = mapGameId(record.gameType);
      if (!(gameId in progress)) return;
      progress[gameId] = Math.max(progress[gameId], progressFromRecord(gameId, record));
    });
    return progress;
  }

  /** 將數值轉換為最接近的 0、50 或 100。後端回傳其他數值時，畫面仍可顯示三格進度條。 */
  function normalizeProgress(value) {
    const number = Number(value) || 0;
    return PROGRESS_STEPS.reduce((closest, step) =>
      Math.abs(step - number) < Math.abs(closest - number) ? step : closest
    );
  }

  function sameStudent(identity, data) {
    return identity && data && identity.grade === data.grade && identity.caseId === data.caseId && identity.school === data.school;
  }

  function sessionPlayer(payload, player) {
    const auth = global.WebGameAuth;
    const session = auth && auth.session;
    // 待送佇列裡可能有損壞的資料（沒有 data）；回 -1 讓呼叫端略過，不要整批重送中斷。
    const data = payload && payload.data;
    if (!auth || !auth.active || !data || !session || session.bodies[0].role !== 'student') return -1;
    if (data.mode === 'double' && session.mode !== 'double') return -1;
    const index = player == null ? session.bodies.findIndex((body) => sameStudent(body, data)) : player - 1;
    return sameStudent(session.bodies[index], data) ? index : -1;
  }

  /** 雙人模式的每筆成績使用本人與搭檔的 token。payload 不包含 token。 */
  /**
   * timeoutMs：後端這麼久沒回應就中斷請求並 reject，呼叫端當成送出失敗（可重送，submissionId 相同不會多一列）。
   * 逾時用 WebGameRuntime.nativeSetTimeout：確定離開後遊戲時鐘是暫停的，一般的 setTimeout 不會走。
   */
  async function submitSession(payload, { player, timeoutMs } = {}) {
    const index = sessionPlayer(payload, player);
    if (index < 0) throw Object.assign(new Error('登入未驗證或成績身分不符'), { status: 401 });
    const session = global.WebGameAuth.session;
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.tokens[index] };
    if (payload.data.mode === 'double') headers['X-Partner-Authorization'] = 'Bearer ' + session.tokens[1 - index];
    let signal;
    let cancelTimer = null;
    if (timeoutMs) {
      const runtime = global.WebGameRuntime;
      const native = runtime && runtime.nativeSetTimeout;
      const controller = new AbortController();
      signal = controller.signal;
      const timer = native
        ? runtime.nativeSetTimeout(() => controller.abort(), timeoutMs)
        : global.setTimeout(() => controller.abort(), timeoutMs);
      cancelTimer = () => (native ? runtime.nativeClearTimeout(timer) : global.clearTimeout(timer));
    }
    try {
      // sentAt：送出當下的裝置時間，每次送出（含補送）重新填，不存進暫存的成績。
      // 後端用它和伺服器時間的差校正裝置時鐘不準造成的起訖時間偏差（#124）。
      // WebGameRuntime 沒有改 Date.now，遊戲暫停時這個值照樣是當下的時間。
      const res = await fetch(`${global.resolveApiBase()}/sessions`, {
        method: 'POST', headers, body: JSON.stringify({ ...payload, sentAt: Date.now() }), signal,
      });
      if (res.status === 401) global.WebGameAuth.invalidate();
      return res;
    } finally {
      if (cancelTimer) cancelTimer();
    }
  }

  /** 漂浮泡泡、勇闖迷宮、指令出擊送成績時等後端的上限（同動物追擊令的 10 秒）。 */
  const SAVE_TIMEOUT_MS = 10000;

  /** UUID v4（成績的 submissionId、雙人局的 pairId 共用）。非 https 的區網網址沒有 randomUUID，改用 getRandomValues。 */
  function uuid() {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  // 成績開局票（#147，見 backend/score_ticket.py）：遊戲開一局、產生 submissionId 時，用這位學生的 token
  // 向後端拿票；存檔時附在 payload.ticket，留底與補送都帶著它。後端只收帶「本人這一局」的票的成績，
  // 別人在這台電腦埋的待送成績拿不到票。只有產生成績的遊戲頁可以替它拿票：
  // 補送（讀 localStorage 的暫存）不呼叫 attachTicket／ensureTicket／lateTicket，只送暫存裡原本的票。
  /** 存檔時還沒有票，最多等這麼久（等開局那次，或重拿一次）。 */
  const TICKET_WAIT_MS = 3000;
  /** 存檔時拿不到票（成績不送、先留底）後，背景補拿票（lateTicket）最多試這麼久；晚到的票補進留底。 */
  const TICKET_LATE_MS = 60000;
  /** 背景補拿票失敗後隔多久再試：從這個值起每次加倍，最多 TICKET_RETRY_MAX_MS；網路恢復（online 事件）時馬上再試。 */
  const TICKET_RETRY_MS = 1000;
  const TICKET_RETRY_MAX_MS = 10000;
  /**
   * 頁面載入時（登入剛驗證通過，網路一定通）先拿這麼多局的 submissionId 與票（#175）。只有裝置說斷線
   * （navigator.onLine 是 false）時開的局才從這裡取，斷線後才開的局（例如再玩一次）也有票。取走一局就補拿一局，網路恢復時也補。
   * 網路通時照舊當場拿：票的簽發時間存成 ticket_issued_at（#140），要是開局時的伺服器時間；
   * 用預拿的票，簽發時間會早於真正開局（只能當下限）。
   */
  const TICKET_POOL_SIZE = 2;
  // key 見 ticketKey；值 { ticket: 字串或 null, pending: 進行中的請求或 null, startedAt: pending 開始的時間 }。
  // 只放記憶體，不寫 storage。
  const tickets = new Map();
  // 預拿的 submissionId，先拿的在前；票在 tickets，一樣只放記憶體。
  const pool = [];

  function ticketKey(submissionId, student) {
    return JSON.stringify([String(submissionId), student.grade, student.caseId, student.school]);
  }

  /** lessonId 底線後的遊戲名稱（同後端 parse_game_name）。 */
  function gameOfLesson(lessonId) {
    return typeof lessonId === "string" ? lessonId.split("_").pop() : "";
  }

  /**
   * 用登入的第 index 位學生的 token 拿票。回傳票或 null，不會 reject。
   * 進行中的請求開始不到 maxAge 就等它；更久的（連線卡住）不再等，重拿一次，「再試一次」才拿得到票。
   */
  function requestTicket(index, gameId, submissionId, maxAge = Infinity) {
    const auth = global.WebGameAuth;
    const session = auth.session;
    const key = ticketKey(submissionId, session.bodies[index]);
    const entry = tickets.get(key) || { ticket: null, pending: null, startedAt: 0 };
    tickets.set(key, entry);
    if (entry.ticket) return Promise.resolve(entry.ticket);
    if (entry.pending && Date.now() - entry.startedAt < maxAge) return entry.pending;
    const pending = (async () => {
      try {
        const res = await fetch(`${global.resolveApiBase()}/sessions/ticket`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.tokens[index] },
          body: JSON.stringify({ gameId, submissionId }),
        });
        if (res.status === 401) auth.invalidate();
        if (!res.ok) return null;
        const body = await res.json();
        const ticket = body && typeof body.ticket === "string" && body.ticket ? body.ticket : null;
        if (ticket) entry.ticket = ticket;
        return ticket;
      } catch (_err) {
        // 連不上、逾時：存檔時 ensureTicket 會再拿一次。
        return null;
      }
    })();
    entry.pending = pending;
    entry.startedAt = Date.now();
    pending.then(() => {
      if (entry.pending === pending) entry.pending = null;
    });
    return pending;
  }

  /** 要替他拿票的登入學生（session.bodies 的索引）。student 有給就只有那位。 */
  function studentIndexes(session, student) {
    return session.bodies.flatMap((body, index) =>
      body.role === "student" && (!student || sameStudent(body, student)) ? [index] : []);
  }

  /** 這一局、這位學生的票：ready 拿到了、pending 還在拿、failed 沒拿到。 */
  function ticketState(session, index, submissionId) {
    const entry = tickets.get(ticketKey(submissionId, session.bodies[index]));
    if (entry && entry.ticket) return "ready";
    return entry && entry.pending ? "pending" : "failed";
  }

  /**
   * 預拿的局：丟掉有人沒拿到票的，補到 TICKET_POOL_SIZE 局，每局替每位登入學生各拿一張。
   * 不是遊戲頁（沒有 WEBGAME_GAME_ID）或登入還沒驗證完時不拿。
   */
  function fillPool() {
    const auth = global.WebGameAuth;
    const session = auth && auth.session;
    const gameId = global.WEBGAME_GAME_ID;
    if (!auth || !auth.active || !session || !gameId) return;
    const indexes = studentIndexes(session);
    if (indexes.length === 0) return;
    for (let at = pool.length - 1; at >= 0; at -= 1) {
      if (indexes.every((index) => ticketState(session, index, pool[at]) !== "failed")) continue;
      indexes.forEach((index) => tickets.delete(ticketKey(pool[at], session.bodies[index])));
      pool.splice(at, 1);
    }
    while (pool.length < TICKET_POOL_SIZE) {
      const submissionId = uuid();
      indexes.forEach((index) => requestTicket(index, gameId, submissionId));
      pool.push(submissionId);
    }
  }

  /** 從預拿的局取一局：這一局要的每位學生都拿到票的優先，其次是都還在拿的。沒有可用的回 null。 */
  function takeFromPool(session, indexes) {
    const states = (submissionId) => indexes.map((index) => ticketState(session, index, submissionId));
    let at = pool.findIndex((submissionId) => states(submissionId).every((state) => state === "ready"));
    if (at < 0) at = pool.findIndex((submissionId) => states(submissionId).every((state) => state !== "failed"));
    return at < 0 ? null : pool.splice(at, 1)[0];
  }

  /** 裝置說斷線了（navigator.onLine 是 false）。說連著不一定真的通：當場拿不到的票由存檔時的 ensureTicket、lateTicket 補拿。 */
  function deviceOffline() {
    return Boolean(global.navigator) && global.navigator.onLine === false;
  }

  /**
   * 產生這一局的 submissionId（取代直接呼叫 uuid()），並確保在背景替它拿票，不擋遊戲。
   * 產生新的、當場拿；裝置說斷線時才從頁面載入時預拿的局取（見 TICKET_POOL_SIZE），沒有可用的一樣產生新的。
   * student（{ grade, caseId, school }）有給就只替那位拿，沒給就是目前登入的每一位學生（雙人兩位各用自己的 token）。
   * 遊戲用頁面的 window.WEBGAME_GAME_ID。登入還沒驗證完時不拿，存檔時 ensureTicket 會補拿。
   */
  function newSubmissionId(student) {
    const auth = global.WebGameAuth;
    const session = auth && auth.session;
    const gameId = global.WEBGAME_GAME_ID;
    if (!auth || !auth.active || !session || !gameId) return uuid();
    const indexes = studentIndexes(session, student);
    if (indexes.length === 0) return uuid();
    let submissionId = deviceOffline() ? takeFromPool(session, indexes) : null;
    if (!submissionId) {
      submissionId = uuid();
      indexes.forEach((index) => requestTicket(index, gameId, submissionId));
    }
    fillPool();
    return submissionId;
  }

  /** 已經拿到這一局、這位學生的票就附在 ticket（回傳新物件），否則回傳原物件。 */
  function attachTicket(payload) {
    const data = payload && payload.data;
    if (!data || payload.ticket || !data.submissionId) return payload;
    const entry = tickets.get(ticketKey(data.submissionId, data));
    return entry && entry.ticket ? { ...payload, ticket: entry.ticket } : payload;
  }

  /** 不受遊戲暫停影響的計時器：確定離開後遊戲時鐘是暫停的，包過的 setTimeout 不會走。 */
  function nativeTimers() {
    const runtime = global.WebGameRuntime;
    return runtime && runtime.nativeSetTimeout
      ? { set: runtime.nativeSetTimeout, clear: runtime.nativeClearTimeout }
      : { set: (fn, ms) => global.setTimeout(fn, ms), clear: (timer) => global.clearTimeout(timer) };
  }

  /** promise 最多等 ms，逾時回 null。 */
  async function within(promise, ms) {
    const timers = nativeTimers();
    let timer = null;
    const deadline = new Promise((resolve) => {
      timer = timers.set(() => resolve(null), ms);
    });
    try {
      return await Promise.race([promise, deadline]);
    } finally {
      timers.clear(timer);
    }
  }

  /**
   * 重試前的等待：wait(ms) 等 ms，網路恢復（online 事件）就提早結束；上一次 wait 之後（例如請求還在路上時）
   * 網路已經恢復過，就不等。用完要 stop()。
   */
  function retryWaiter() {
    const canListen = typeof global.addEventListener === "function";
    let woke = false;
    let wake = null;
    const onOnline = () => {
      woke = true;
      if (wake) wake();
    };
    if (canListen) global.addEventListener("online", onOnline);
    return {
      wait(ms) {
        return new Promise((resolve) => {
          const timers = nativeTimers();
          let timer = null;
          const done = () => {
            timers.clear(timer);
            wake = null;
            woke = false;
            resolve();
          };
          if (woke) return done();
          wake = done;
          timer = timers.set(done, ms);
        });
      },
      stop() {
        if (canListen) global.removeEventListener("online", onOnline);
      },
    };
  }

  /**
   * 存檔時用：還沒有票就等開局那次，或用這位學生的 token 重拿一次，最多 timeoutMs。不會 reject。
   * 回傳帶票的新物件；拿了但拿不到（斷線、逾時、拿票被拒）回傳 null，這時不要送（後端只會拒收）；
   * 不能替它拿（不是目前登入學生的成績、沒有 submissionId）回傳原物件，照原本的方式送。
   * 開始超過 timeoutMs 的請求不再等，重拿一次。逾時用不受遊戲暫停影響的計時器。
   */
  async function ensureTicket(payload, { timeoutMs = TICKET_WAIT_MS } = {}) {
    const attached = attachTicket(payload);
    if (!attached || attached.ticket) return attached;
    const index = sessionPlayer(payload);
    if (index < 0 || !payload.data.submissionId) return payload;
    const request = requestTicket(index, gameOfLesson(payload.lessonId), payload.data.submissionId, timeoutMs);
    const ticket = await within(request, timeoutMs);
    return ticket ? { ...payload, ticket } : null;
  }

  /**
   * 登入正在重新驗證（require-student.js 的 validate，例如登入到期、從上一頁返回）：WebGameAuth.active 暫時是 false，
   * sessionPlayer 回 -1，但 payload 仍是這組登入的學生，驗證完就能替它拿票。
   */
  function revalidating(payload) {
    const auth = global.WebGameAuth;
    const session = auth && auth.session;
    const data = payload && payload.data;
    if (!auth || auth.active || !session || !data) return false;
    if (data.mode === "double" && session.mode !== "double") return false;
    return session.bodies.some((body) => body.role === "student" && sameStudent(body, data));
  }

  /**
   * 存檔時拿不到票、成績先留底之後，在背景替它拿票（#175）：拿不到就隔一陣子再試（TICKET_RETRY_MS 起加倍），
   * 網路恢復（online 事件）時馬上再試，直到拿到或超過 timeoutMs。斷線時拿票的請求會立刻失敗，只試一次等於沒有補拿。
   * 登入重新驗證期間不拿、也不放棄，照樣隔一陣子再試（#187：斷線時登入剛好到期）。
   * 每次最多等 TICKET_WAIT_MS：卡住的請求不一直等，下一次重拿。
   * beforeTry：每次拿票之前呼叫（留底那邊用來把送出中標記重新計時：等票最久和標記的期限一樣長，不重新計時的話
   * 等票的最後幾秒別的分頁會當成過期）。
   * 回傳同 ensureTicket：帶票的新物件；超過時限、登入失效（拿票回 401）回傳 null；不能替它拿回傳原物件。不會 reject。
   */
  async function lateTicket(payload, { timeoutMs = TICKET_LATE_MS, beforeTry } = {}) {
    const deadline = Date.now() + timeoutMs;
    const waiter = retryWaiter();
    let pause = TICKET_RETRY_MS;
    try {
      for (;;) {
        const left = deadline - Date.now();
        if (left <= 0) return null;
        if (typeof beforeTry === "function") beforeTry();
        if (!revalidating(payload)) {
          const result = await ensureTicket(payload, { timeoutMs: Math.min(left, TICKET_WAIT_MS) });
          if (result) return result;
          if (sessionPlayer(payload) < 0 && !revalidating(payload)) return null;
        }
        const rest = deadline - Date.now();
        if (rest <= 0) return null;
        await waiter.wait(Math.min(pause, rest));
        pause = Math.min(pause * 2, TICKET_RETRY_MAX_MS);
      }
    } finally {
      waiter.stop();
    }
  }

  // 頁面載入（登入驗證通過後才會載入這支程式）時預拿；網路恢復時把沒拿到的補拿。
  fillPool();
  if (typeof global.addEventListener === "function") global.addEventListener("online", fillPool);

  global.WebGameApi = {
    uuid,
    newSubmissionId,
    attachTicket,
    ensureTicket,
    lateTicket,
    TICKET_WAIT_MS,
    TICKET_LATE_MS,
    SAVE_TIMEOUT_MS,
    submitSession,
    sessionPlayer,
    loginStudent,
    loginStudentPair,
    loginTeacher,
    authGet,
    authPost,
    logout,
    logoutAll,
    storedTokens,
    fetchAttention,
    fetchAssets,
    fetchAssetFiles,
    mapGameId,
    progressFromRecord,
    GAMES,
    emptyProgress,
    dayProgress,
    normalizeProgress,
  };

  // 比這支先載入的 shared/score-outbox.js 等這個事件才做載入時的補送（#187）。
  if (typeof global.dispatchEvent === 'function') global.dispatchEvent(new global.Event('webgame:api-ready'));
})(window);
