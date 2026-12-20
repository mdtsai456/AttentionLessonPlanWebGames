// 送不出去的成績先留在 localStorage，之後替同一位登入學生補送。
// 動物追擊令、漂浮泡泡、指令出擊、勇闖迷宮共用；規則照賽道攔截原有的做法（DCCS_*/js/net/client.js），
// 賽道攔截仍用自己的 dccs_pending_*。要在 api.js 之後載入。
//   const saved = await WebGameOutbox.submit(payload, { player });  // true：後端收下了；false：沒存好
// 同一局（同一位學生、同一個 submissionId）的去重在這裡（#187）：已存好的關卡不再送，正在送的不另送。
// 送出前就先留底，送成功才刪掉：請求還在路上時直接關掉分頁，成績也已經在這台電腦。
// 載入這支程式時自動補送一次。暫存的是成績本文，不含 token。
// 存檔時拿不到這一局的成績票（#147）就不送，背景補拿到票再補進留底（#175，見 noTicket）。
// 被後端退回的成績（#139）記下狀態碼與原因（rejection 欄位），補送後回報後端，老師平台就看得到；
// 選遊戲頁只給目前登入的學生看自己的（listOwnRejected），老師處理完可以清掉（clearOwnRejected）。
(function (global) {
  const PENDING_PREFIX = 'webgame_pending_';
  // 被後端永久拒絕的成績移到這裡：不再重送，資料留著供人工處理，也不會擋住後面的成績。
  const REJECTED_PREFIX = 'webgame_rejected_';
  // 賽道攔截自己的被拒暫存（DCCS_*/js/net/client.js），選遊戲頁要一起列出來。
  const DCCS_REJECTED_PREFIX = 'dccs_rejected_';
  // 賽道攔截的待送暫存。它自己只在開啟賽道攔截時補送；這裡（選遊戲頁與另外四款遊戲載入時）也替它補送，
  // 學生之後沒再開賽道攔截，成績也送得出去。賽道攔截的頁面沒有載入這支程式，不會兩邊同時送。
  const DCCS_PENDING_PREFIX = 'dccs_pending_';
  // 「這筆暫存正在送」的標記：key 是 SENDING_PREFIX + 暫存的 key，值是開始送的毫秒。
  // 先留底之後，正在送的成績也在 localStorage；補送（這一頁或別的分頁）看到新的標記就跳過，
  // 不會同一筆送兩次。賽道攔截（DCCS_*/js/net/client.js）用同一種標記。
  // 頁面關掉時拿掉這一頁的標記（請求會被中斷）；當掉沒拿掉的，超過 SENDING_TTL_MS 就不算數。
  const SENDING_PREFIX = 'webgame_sending_';
  const SENDING_TTL_MS = 60 * 1000;
  // 這些 4xx 之後可能會成功（重新登入、稍後再試），其餘 4xx 視為永久拒絕。
  const RETRYABLE_CLIENT_STATUSES = new Set([401, 403, 408, 429]);

  function isPermanentRejection(status) {
    return typeof status === 'number' && status >= 400 && status < 500 && !RETRYABLE_CLIENT_STATUSES.has(status);
  }

  // 後端收下成績一律回 201（backend/routers/sessions.py）。其他 2xx 多半是代理或登入閘道的頁面，不算存好、留著補送。
  function succeeded(res) {
    return Boolean(res) && res.status === 201;
  }

  function storage() {
    try {
      return global.localStorage || null;
    } catch (_err) {
      // 隱私模式等情況下，讀取 localStorage 可能拋出錯誤。
      return null;
    }
  }

  /** 指定前綴的暫存，依 key 排序（即產生順序）。壞掉的資料直接刪掉（prune 為 false 時只略過）。 */
  function collect(prefix, prune = true) {
    const store = storage();
    const found = [];
    if (!store) return found;
    const keys = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && key.startsWith(prefix)) keys.push(key);
    }
    keys.sort();
    for (const key of keys) {
      let payload = null;
      try {
        payload = JSON.parse(store.getItem(key));
      } catch (_err) {
        payload = null;
      }
      if (payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object') {
        found.push({ key, payload });
      } else if (prune) {
        try { store.removeItem(key); } catch (_removeErr) { /* 忽略刪除失敗。 */ }
      }
    }
    return found;
  }

  function sameStudent(a, b) {
    return Boolean(a && b) && a.grade === b.grade && a.caseId === b.caseId && a.school === b.school;
  }

  /** 同一位學生、同一款遊戲、同一局（submissionId）。沒有 submissionId 的成績各算各的。 */
  function samePlay(a, b) {
    return Boolean(a.data.submissionId) && a.data.submissionId === b.data.submissionId
      && a.lessonId === b.lessonId && sameStudent(a.data, b.data);
  }

  /** 成績的關卡；沒有或不是數字時為 null。 */
  function stageValue(payload) {
    const stats = Array.isArray(payload.data.stats) ? payload.data.stats : [];
    const item = stats.find((stat) => stat && typeof stat.apiname === 'string' && stat.apiname.endsWith('_stage'));
    const stage = item ? Number(item.value) : NaN;
    return Number.isFinite(stage) ? stage : null;
  }

  function stageOf(payload) {
    return stageValue(payload) ?? 0;
  }

  /**
   * 留底，回傳存放的 key（沒存成為 null）。同一局只留一筆：關卡較高（或相同）的取代原本那筆，
   * 較低的不蓋掉較高的（這時回傳 null）。
   */
  function keep(payload) {
    const store = storage();
    if (!store || !payload || !payload.data || typeof payload.data !== 'object') return null;
    try {
      const existing = collect(PENDING_PREFIX).find((entry) => samePlay(entry.payload, payload));
      if (existing && stageOf(existing.payload) > stageOf(payload)) return null;
      // 雙人兩位可能在同一毫秒留底，加亂數避免 key 重複。
      const key = existing
        ? existing.key
        : `${PENDING_PREFIX}${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      store.setItem(key, JSON.stringify(payload));
      return key;
    } catch (_err) {
      // localStorage 不能用（滿了、被停用）時，送成績的結果照樣回給呼叫端。
      return null;
    }
  }

  // 這一頁正在送的暫存 key 與筆數：同一局的第 3 關還在送時第 6 關也可能開始送，兩筆共用一個 key。
  const sendingHere = new Map();

  function markSending(key) {
    sendingHere.set(key, (sendingHere.get(key) || 0) + 1);
    try { storage().setItem(SENDING_PREFIX + key, String(Date.now())); } catch (_err) { /* 只是少了跨分頁的提示。 */ }
  }

  // 這一頁還在送（或等票）的標記重新計時，筆數不變：跨分頁看到的「開始送的時間」換成現在。
  function touchSending(key) {
    if (!sendingHere.has(key)) return;
    try { storage().setItem(SENDING_PREFIX + key, String(Date.now())); } catch (_err) { /* 只是少了跨分頁的提示。 */ }
  }

  function unmarkSending(key) {
    const count = (sendingHere.get(key) || 0) - 1;
    if (count > 0) {
      sendingHere.set(key, count);
      return;
    }
    sendingHere.delete(key);
    try { storage().removeItem(SENDING_PREFIX + key); } catch (_err) { /* 過了 SENDING_TTL_MS 就不算數。 */ }
  }

  /** 這筆暫存是不是正在送（這一頁，或別的分頁一分鐘內開始送的）。過期的標記順手刪掉。 */
  function isSending(store, key) {
    if (sendingHere.has(key)) return true;
    let startedAt = null;
    try { startedAt = store.getItem(SENDING_PREFIX + key); } catch (_err) { return false; }
    if (startedAt === null) return false;
    const age = Date.now() - Number(startedAt);
    if (age >= 0 && age < SENDING_TTL_MS) return true;
    try { store.removeItem(SENDING_PREFIX + key); } catch (_err) { /* 下次再刪。 */ }
    return false;
  }

  /** 暫存還是當初讀到的那筆（送出途中沒被換成同一局較高的關卡）。 */
  function unchanged(store, key, payload) {
    try {
      return store.getItem(key) === JSON.stringify(payload);
    } catch (_err) {
      return false;
    }
  }

  /** 這一局已經存到 payload 的關卡：刪掉同一局、關卡不高於它的暫存。 */
  function forget(payload) {
    const store = storage();
    if (!store || !payload || !payload.data || typeof payload.data !== 'object') return;
    for (const entry of collect(PENDING_PREFIX)) {
      if (!samePlay(entry.payload, payload) || stageOf(entry.payload) > stageOf(payload)) continue;
      try { store.removeItem(entry.key); } catch (_err) { /* 留著也只是多送一次，後端認得 submissionId。 */ }
    }
  }

  // 這一頁每一局的存檔狀態，key 見 playKey：saved 是後端已收下的最高關卡；sending 是正在送的那次
  // { stage, promise }；rejected 是被永久拒絕的最高關卡與狀態碼 { stage, status }。
  const plays = new Map();

  /** 同一位學生、同一款遊戲、同一局（同 samePlay）。沒有 submissionId 的成績不去重，回 null。 */
  function playKey(payload) {
    const data = payload && payload.data;
    if (!data || !data.submissionId) return null;
    return JSON.stringify([payload.lessonId, data.grade, data.caseId, data.school, data.submissionId]);
  }

  /**
   * 送成績，回 true（後端收下了）或 false（沒存好），不丟錯誤。沒存好的原因看 rejectedByServer()、missingTicket()，
   * 這一次的成績有沒有留在這台電腦看 keptLocally()（leave-confirm.js 的 saveBeforeLeave 用它們決定怎麼說）。
   * opts 同 WebGameApi.submitSession（雙人傳 player）；沒給 timeoutMs 時用 SAVE_TIMEOUT_MS。
   * 同一局在這一頁已經存好同一關或更高的關卡就不再送、直接回 true；同一關或更高的關卡正在送就等那一次；
   * 同一關或更高的關卡被後端永久拒絕過就不再送（送幾次都會被拒），回 false。所以離開、中場返回、
   * 打完時都可以直接呼叫，不必自己記送過哪一關。送失敗的下次呼叫會重送（同一個 submissionId，後端只存一列）。
   * 送出期間交給 trackSave（shared/leave-confirm.js），直接關分頁或重新整理時繼續跳離開詢問。
   */
  function submit(payload, opts) {
    const key = playKey(payload);
    const play = key ? plays.get(key) || {} : null;
    if (key) plays.set(key, play);
    const stage = stageOf(payload);
    if (play) {
      if (play.saved >= stage) return Promise.resolve(true);
      if (play.sending && play.sending.stage >= stage) return play.sending.promise;
      if (play.rejected && play.rejected.stage >= stage) {
        recordFailure(play.rejected.status, payload, null);
        return Promise.resolve(false);
      }
    }
    const sending = save(payload, opts).then((status) => {
      if (play) {
        if (status === SAVED) play.saved = Math.max(play.saved || 0, stage);
        else if (isPermanentRejection(status)) play.rejected = { stage: Math.max(play.rejected ? play.rejected.stage : 0, stage), status };
        if (play.sending && play.sending.promise === sending) play.sending = null;
      }
      return status === SAVED;
    });
    if (play) play.sending = { stage, promise: sending };
    if (typeof global.trackSave === 'function') {
      try { global.trackSave(sending); } catch (_err) { /* 少了離開詢問，成績照樣送。 */ }
    }
    return sending;
  }

  // save 的結果：後端收下了是 SAVED，否則是沒存好的原因（同 failures 的 status）。
  const SAVED = 'saved';

  // 遊戲頁存檔：附上開局拿的成績票（#147，見 shared/api.js），留底後送出。開局沒拿到票時先標記送出中
  // （補送不會搶著送這筆沒票的），限時補拿一次，拿到就更新留底再送；拿不到就不送，背景繼續補拿（見 noTicket）。
  // 補送（flushOnce）不拿票，只送暫存裡原本的票。
  async function save(payload, opts) {
    const api = global.WebGameApi;
    let body = typeof api.attachTicket === 'function' ? api.attachTicket(payload) : payload;
    const key = keep(body);
    if (key) markSending(key);
    try {
      if (!body.ticket && typeof api.ensureTicket === 'function') {
        const ticketed = await api.ensureTicket(body);
        if (!ticketed) return noTicket(body);
        if (ticketed.ticket) {
          body = ticketed;
          keep(body);
        }
      }
      return await send(body, { timeoutMs: api.SAVE_TIMEOUT_MS, ...opts });
    } finally {
      if (key) unmarkSending(key);
    }
  }

  // submit 因為拿不到這一局的票而沒送的那筆，在 failures 裡記成這個（見 missingTicket）。
  const NO_TICKET = 'no-ticket';

  // 這一頁拿不到這一局的票（斷線、逾時）：不送，送了後端只會以「缺少成績票」拒收，成績就移到被退回。
  // 留在這台電腦、畫面說網路不穩，「再試一次」會再拿一次票。補送不拿票，這筆沒補到票的話之後補送一定被退回，
  // 所以畫面不說會補送（missingTicket，#175）。背景繼續補拿票（見 waitForTicket）。
  function noTicket(payload) {
    console.error('拿不到成績票，成績先留在這台電腦');
    const key = keep(payload);
    recordFailure(NO_TICKET, payload, key);
    if (key) waitForTicket(key, payload);
    return NO_TICKET;
  }

  // 正在背景補拿票的留底 key：同一局再試一次又拿不到時，不另外補拿。
  const waitingTicket = new Set();

  // 背景補拿這一局的票（WebGameApi.lateTicket：斷線時隔一陣子再試、網路恢復時馬上試，最多 TICKET_LATE_MS），
  // 拿到就補進留底，離開這一頁後的補送也帶得到（只有產生成績的這一頁拿得到這一局的票）。
  // 補拿期間留著送出中標記（重新計時）：別的分頁的補送不會先把沒票的這筆送出去，送了一定被退回。
  // 開頭（第一個 await 之前）就標記，submit 的 finally 拿掉自己那一筆時標記還在。
  // 補拿最久（TICKET_LATE_MS）和標記的期限（SENDING_TTL_MS）一樣長：每次重拿前再重新計時，最後幾秒也不會過期。
  async function waitForTicket(key, payload) {
    const api = global.WebGameApi;
    if (waitingTicket.has(key) || typeof api.lateTicket !== 'function') return;
    waitingTicket.add(key);
    markSending(key);
    try {
      const ticketed = await api.lateTicket(payload, { beforeTry: () => touchSending(key) });
      if (ticketed && ticketed.ticket) attachStored(key, payload, ticketed.ticket);
    } catch (_err) {
      // lateTicket 不會 reject。
    } finally {
      waitingTicket.delete(key);
      unmarkSending(key);
    }
  }

  /** 留底還是 payload 這一局、還沒有票：補上 ticket（同一局的各關卡共用一張票，留底換成較高關卡也一樣補）。 */
  function attachStored(key, payload, ticket) {
    const store = storage();
    if (!store) return;
    try {
      const stored = JSON.parse(store.getItem(key));
      if (stored && stored.data && !stored.ticket && samePlay(stored, payload)) {
        store.setItem(key, JSON.stringify({ ...stored, ticket }));
      }
    } catch (_err) {
      // 存不進去：之後補送沒有票，後端拒收，移到被退回。
    }
  }

  /** 送出一次，回傳 SAVED 或沒存好的原因（HTTP 狀態碼；連不上、逾時為 null）。 */
  async function send(payload, opts) {
    let res;
    try {
      res = await global.WebGameApi.submitSession(payload, opts);
    } catch (error) {
      console.error('成績送出失敗：', error);
      const status = error && typeof error.status === 'number' ? error.status : null;
      // 已經先留底；送出途中被清掉（例如別處刪了）就再留一次，失敗的成績一定在這台電腦。
      recordFailure(status, payload, keep(payload));
      return status;
    }
    if (succeeded(res)) {
      forget(payload);
      return SAVED;
    }
    const status = res ? res.status : null;
    console.error('成績送出失敗：', status);
    const permanent = isPermanentRejection(status);
    const reason = permanent ? await rejectionReason(res) : null;
    const key = keep(payload);
    // 被後端永久拒絕：當場移到被退回並回報（#187），不留在待送等下次補送再送一次。
    if (key && permanent && reject(storage(), key, payload, status, reason)) reportRejected().catch(() => {});
    recordFailure(status, payload, key);
    return status;
  }

  /** 被後端永久拒絕的那筆暫存移到被退回（記下狀態碼與原因）：不再重送，資料留著供人工處理，也不擋住後面的成績。 */
  function reject(store, key, payload, status, reason) {
    console.error('成績被伺服器拒絕，已移出待送佇列（需要人工處理）：', status, payload);
    const dccs = key.startsWith(DCCS_PENDING_PREFIX);
    const prefix = dccs ? DCCS_REJECTED_PREFIX : REJECTED_PREFIX;
    // 同一局只留一筆被退回的（同 keep）：再試一次又被拒不多一筆，較高關卡取代較低的。
    const existing = collect(prefix, !dccs).find((entry) => samePlay(entry.payload, payload));
    try {
      if (!existing || stageOf(existing.payload) <= stageOf(payload)) {
        const rejectedKey = existing ? existing.key : key.replace(dccs ? DCCS_PENDING_PREFIX : PENDING_PREFIX, prefix);
        store.setItem(rejectedKey, JSON.stringify({ ...payload, rejection: { status, reason, at: Date.now() } }));
      }
      store.removeItem(key);
      return true;
    } catch (_err) {
      // 移不過去就留在原處。
      return false;
    }
  }

  // submit 沒存好的每一筆：status 是原因（HTTP 狀態碼；連不上、逾時為 null；沒拿到票是 NO_TICKET），
  // kept 是這一筆成績有沒有留在這台電腦（待送或被退回）。畫面在每次存檔前 resetFailures()，存完用
  // rejectedByServer()、missingTicket()、keptLocally() 決定怎麼說。雙人一次送兩筆，所以是陣列。
  let failures = [];
  function resetFailures() {
    failures = [];
  }

  /** 記下一筆沒存好的成績。key 是留底的 key；沒拿到 key 時（同一局已有較高關卡的留底）看這台電腦還有沒有這一局。 */
  function recordFailure(status, payload, key) {
    failures.push({ status, kept: Boolean(key) || held(payload) });
  }

  /** 同一局、關卡不低於 payload 的成績還在這台電腦（待送或被退回）。 */
  function held(payload) {
    return collect(PENDING_PREFIX).concat(collect(REJECTED_PREFIX))
      .some((entry) => samePlay(entry.payload, payload) && stageOf(entry.payload) >= stageOf(payload));
  }

  /** 上次 resetFailures() 之後，有沒有成績被後端明確拒絕（重試也不會成功的 4xx）。 */
  function rejectedByServer() {
    return failures.some((failure) => isPermanentRejection(failure.status));
  }
  /**
   * 上次 resetFailures() 之後，有沒有成績因為拿不到這一局的票而沒送（#175）。這種成績留在這台電腦，
   * 背景補拿到票之前離開，之後補送一定被退回：離開詢問不能說會補送。
   */
  function missingTicket() {
    return failures.some((failure) => failure.status === NO_TICKET);
  }
  /**
   * 上次 resetFailures() 之後沒存好的成績都留在這台電腦（待送或被退回）。看的是這幾筆成績本身，
   * 不是這位學生有沒有任何待送（#187）：儲存空間滿了、別的一局還在待送時，這一次的沒有留底。
   */
  function keptLocally() {
    return failures.length > 0 && failures.every((failure) => failure.kept);
  }

  // 讀退回原因最多等這麼久。submitSession 拿到回應標頭就停表，回應本文卡住時不限時的話，存檔就一直等。
  const REASON_WAIT_MS = 3000;

  /** 在 ms 毫秒內讀完 promise 的結果，讀不完回 null。用不受遊戲暫停影響的計時器（確定離開後遊戲時鐘會停）。 */
  function within(promise, ms) {
    const runtime = global.WebGameRuntime;
    const set = runtime && runtime.nativeSetTimeout ? runtime.nativeSetTimeout : global.setTimeout;
    const clear = runtime && runtime.nativeClearTimeout ? runtime.nativeClearTimeout : global.clearTimeout;
    if (typeof set !== 'function') return promise;
    let timer;
    const expired = new Promise((resolve) => { timer = set(() => resolve(null), ms); });
    return Promise.race([promise, expired]).finally(() => { if (typeof clear === 'function') clear(timer); });
  }

  /** 後端退回時給的原因：detail 字串，或 422 的欄位錯誤清單。讀不到（或 REASON_WAIT_MS 內讀不完）回 null。 */
  async function rejectionReason(res) {
    try {
      const body = await within(res.clone().json(), REASON_WAIT_MS);
      const detail = body && body.detail;
      if (typeof detail === 'string') return detail;
      if (Array.isArray(detail)) {
        const parts = detail.map((item) => {
          if (!item || typeof item.msg !== 'string') return '';
          const where = Array.isArray(item.loc) ? item.loc.filter((part) => part !== 'body').join('.') : '';
          return where ? `${where}：${item.msg}` : item.msg;
        }).filter(Boolean);
        return parts.length ? parts.join('；') : null;
      }
    } catch (_err) {
      // 不是 JSON（例如代理伺服器的錯誤頁）。
    }
    return null;
  }

  async function flushOnce() {
    const api = global.WebGameApi;
    const result = { attempted: 0, sent: 0, failed: 0, rejected: 0 };
    const store = storage();
    if (!store || !api || !api.submitSession || !api.sessionPlayer) return result;
    for (const { key, payload } of collect(PENDING_PREFIX).concat(collect(DCCS_PENDING_PREFIX, false))) {
      // 不是目前登入學生的成績不送；雙人成績要等雙人登入（需要搭檔的 token）。
      if (api.sessionPlayer(payload) < 0) continue;
      // 正在送（剛留底的 submit，這一頁或別的分頁）：交給它，不另送一次。
      if (isSending(store, key)) continue;
      result.attempted += 1;
      let status = null;
      let reason = null;
      // 補送期間也留標記：別的分頁不會同時送，選遊戲頁也不會把它列成待送。
      markSending(key);
      try {
        const res = await api.submitSession(payload, { timeoutMs: api.SAVE_TIMEOUT_MS });
        if (succeeded(res)) {
          // 送出途中同一局換成較高關卡（遊戲又送了一筆）的話留著，那筆還沒存好。
          // 刪除失敗時下次會再送一次，同一個 submissionId 後端只存一列。
          if (unchanged(store, key, payload)) {
            try { store.removeItem(key); } catch (_err) { /* 同上 */ }
          }
          result.sent += 1;
          continue;
        }
        status = res ? res.status : null;
        if (res && isPermanentRejection(status)) reason = await rejectionReason(res);
      } catch (error) {
        status = error && typeof error.status === 'number' ? error.status : null;
      } finally {
        unmarkSending(key);
      }
      if (isPermanentRejection(status)) {
        // 送出途中同一局換成較高關卡：被拒的是舊的那筆，新的留著下次送。
        if (!unchanged(store, key, payload)) continue;
        reject(store, key, payload, status, reason);
        result.rejected += 1;
        continue;
      }
      // 暫時失敗（斷線、5xx、登入失效）：留著，這次不再往下送。
      result.failed += 1;
      break;
    }
    return result;
  }

  // 同時呼叫共用一次，避免同一筆送兩次。補送完在背景回報被退回的成績（不讓呼叫端多等）。
  let flushing = null;
  function flush() {
    if (!flushing) {
      flushing = flushOnce().finally(() => {
        flushing = null;
        reportRejected().catch(() => {});
      });
    }
    return flushing;
  }

  /** 目前登入的學生（雙人登入是兩位）的身分與 token。不是學生登入時是空陣列。 */
  function loggedInStudents() {
    const auth = global.WebGameAuth;
    const session = auth && auth.active ? auth.session : null;
    if (!session || !Array.isArray(session.bodies) || !Array.isArray(session.tokens)) return [];
    return session.bodies
      .map((body, index) => ({ body, token: session.tokens[index] }))
      .filter(({ body, token }) => body && body.role === 'student' && token);
  }

  function allRejected() {
    return collect(REJECTED_PREFIX).concat(collect(DCCS_REJECTED_PREFIX, false));
  }

  /** 目前登入的學生自己被退回的成績（含賽道攔截的）。別人的不列：共用電腦上看不到上一位的（#139）。 */
  function listOwnRejected() {
    const students = loggedInStudents();
    return allRejected().filter(({ payload }) => students.some(({ body }) => sameStudent(body, payload.data)));
  }

  /** 刪掉目前登入的學生自己被退回的成績，回傳刪了幾筆。老師下載、處理完之後用（選遊戲頁的「清除」）。 */
  function clearOwnRejected() {
    const store = storage();
    if (!store) return 0;
    let cleared = 0;
    for (const { key } of listOwnRejected()) {
      try {
        store.removeItem(key);
        cleared += 1;
      } catch (_err) {
        // 刪不掉就留著，畫面上還看得到。
      }
    }
    return cleared;
  }

  /**
   * 把目前登入學生被退回、還沒回報的成績回報後端（POST /api/sessions/rejections，#139），老師平台就看得到。
   * 只送「誰、哪一款、第幾天、關卡、退回原因」，不送成績內容與票。用成績本人的 token：雙人登入時各用各的，
   * 不是目前登入學生的留到他下次登入。回報成功（後端記下）就在暫存標 rejection.reported，不再回報；
   * 連不上、登入失效就停，下次補送完再試。
   */
  async function reportOnce() {
    const store = storage();
    const students = loggedInStudents();
    if (!store || students.length === 0 || typeof global.resolveApiBase !== 'function' || typeof global.fetch !== 'function') {
      return 0;
    }
    let reported = 0;
    for (const { key, payload } of allRejected()) {
      const rejection = payload.rejection && typeof payload.rejection === 'object' ? payload.rejection : {};
      if (rejection.reported) continue;
      const owner = students.find(({ body }) => sameStudent(body, payload.data));
      if (!owner) continue;
      const data = payload.data;
      let res;
      try {
        res = await global.fetch(`${global.resolveApiBase()}/sessions/rejections`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + owner.token },
          body: JSON.stringify({
            lessonId: payload.lessonId,
            submissionId: data.submissionId,
            mode: data.mode,
            currentDay: data.currentDay,
            stage: stageValue(payload),
            endTime: data.endTime,
            status: rejection.status ?? null,
            reason: rejection.reason ?? null,
          }),
        });
      } catch (_err) {
        break;
      }
      if (res.status === 401 && global.WebGameAuth && typeof global.WebGameAuth.invalidate === 'function') {
        global.WebGameAuth.invalidate();
      }
      if (!res.ok) break;
      let body = null;
      try { body = await res.json(); } catch (_err) { body = null; }
      // 這位學生沒處理的回報已達上限，後端沒記：不標記，等老師處理掉一些之後再回報。
      if (!body || body.recorded !== true) continue;
      // 回報途中被清掉（或換成別的內容）就不寫回，免得把清掉的又存回去。
      if (!unchanged(store, key, payload)) continue;
      try {
        store.setItem(key, JSON.stringify({ ...payload, rejection: { ...rejection, reported: true } }));
        reported += 1;
      } catch (_err) {
        // 標不上的話下次會再回報一次，後端同一局只留一列。
      }
    }
    return reported;
  }

  let reporting = null;
  function reportRejected() {
    if (!reporting) reporting = reportOnce().finally(() => { reporting = null; });
    return reporting;
  }

  global.WebGameOutbox = {
    submit,
    flush,
    listPending: () => collect(PENDING_PREFIX),
    listRejected: () => collect(REJECTED_PREFIX),
    /** 這台裝置上所有被後端拒絕、不會再送的成績（含賽道攔截的），不分學生。 */
    listAllRejected: allRejected,
    listOwnRejected,
    clearOwnRejected,
    reportRejected,
    /**
     * 這台裝置上所有還沒送出的成績（含賽道攔截的），不分學生與模式：要等那位學生下次在這台電腦登入
     * （雙人成績要雙人登入）才會補送；沒有 ticket 的（拿不到成績票，#175）補送一定被退回。
     * 正在送的（這一頁或別的分頁，見 isSending；含背景補拿票中的）不列。選遊戲頁用來提醒老師。
     */
    listAllPending: () => {
      const store = storage();
      return collect(PENDING_PREFIX).concat(collect(DCCS_PENDING_PREFIX, false))
        .filter(({ key }) => !isSending(store, key));
    },
    isPermanentRejection,
    resetFailures,
    rejectedByServer,
    missingTicket,
    keptLocally,
  };

  // 頁面關掉時請求會被中斷：拿掉這一頁的送出標記，下一頁載入時馬上補送，不用等標記過期。
  if (typeof global.addEventListener === 'function') {
    global.addEventListener('pagehide', () => {
      const store = storage();
      if (!store) return;
      for (const key of sendingHere.keys()) {
        try { store.removeItem(SENDING_PREFIX + key); } catch (_err) { /* 過了 SENDING_TTL_MS 就不算數。 */ }
      }
    });
  }

  // 頁面載入（登入驗證通過後才會載入這支程式）時在背景補送，不擋住遊戲開始。
  flush().catch(() => {});
})(window);
