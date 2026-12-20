// 同一個瀏覽器的分頁共用一組登入。
//
// 登入身分存在各分頁自己的 sessionStorage（一個物件，見 save），頁面一律透過 require-student.js 的
// WebGameAuth 讀；另外在 localStorage 放一份副本：
// - 新分頁開啟時，把副本複製到自己的 sessionStorage，不用重新登入。
// - 登出、登入失效或換帳號時，副本會被刪除或換掉。其他分頁收到 storage 事件後清掉自己的
//   登入並回登入頁，避免繼續用舊帳號作答、成績記到別人名下。
//
// 副本只記錄「誰登入了」；登入是否仍有效，一律由 require-student.js 呼叫 /auth/me 判斷。
//
// 只有「還有這組登入的分頁開著」時才共用：每個登入中的分頁每 10 秒在 ALIVE_KEY 記一次自己還在，
// 關閉分頁（pagehide）時移除自己。新分頁、登入頁只在 30 秒內有分頁回報過時才沿用副本。
// 共用電腦上，學生沒登出就關掉整個瀏覽器，下一位打開網站時要重新登入，不會進到前一位的帳號。
// 超過 3 分鐘都沒有分頁回報的副本視為被丟下：下次有頁面載入時刪除，並向後端登出裡面的 token，
// 不讓它留在瀏覽器裡等伺服器 30 分鐘閒置才失效。
// 各功能頁要在 require-student.js 之前同步載入本檔。
// 登入頁加 data-restore="manual"：不自動複製，由 Home/app.js 決定要不要直接進入。
(function (global) {
  const SHARED_KEY = "webgame_login";
  // 這個分頁的登入身分（Home 登入時由 save 寫入）。內容只有 require-student.js 讀（identity()）。
  const IDENTITY_KEY = "webgame_identity";
  // 這個分頁目前用的是哪一次登入；和副本的 id 不同，代表別的分頁已登出或換了帳號。
  const ID_KEY = "login_share_id";
  // 還開著的分頁：{ id: 副本 id, tabs: { 分頁 id: 最後回報時間 } }。和副本分開存，
  // 定期回報不會觸發其他分頁對 SHARED_KEY 的 storage 處理。
  const ALIVE_KEY = "webgame_login_alive";
  // 這個分頁的 id，存在 sessionStorage：同一個分頁換頁後沿用，複製分頁時兩邊會不同。
  const TAB_KEY = "login_share_tab";
  const BEAT_MS = 10 * 1000;
  const ALIVE_WINDOW_MS = 30 * 1000;
  // 多久沒有分頁回報才刪除副本並登出。比 ALIVE_WINDOW_MS 長很多：瀏覽器會把背景分頁的計時器
  // 放慢到一分鐘一次，同一個分頁換頁時也有一小段沒人回報，這些都不能被當成已經離開。
  const ABANDONED_AFTER_MS = 3 * 60 * 1000;

  const entry = document.currentScript;
  const homeHref = new URL("../Home/index.html", entry.src).href;
  const isLoginPage = entry.dataset.restore === "manual";
  let onSharedLogin = null;
  // 登入頁存好副本後會立刻換到 Select 或老師後台，這次離開不從「還開著的分頁」移除自己。
  // 否則從離開登入頁到下一頁回報之間，這組登入看起來沒有分頁開著：同時被換帳號導回登入頁的
  // 其他分頁剛好在這時載入，就不會跟著進入，停在登入頁。分頁如果在這之間被關掉，這筆紀錄
  // 30 秒沒有更新就不算數，和分頁當掉、沒觸發 pagehide 時一樣。
  let keepOnLeave = false;
  // 先記住原生的計時器：遊戲頁之後會由 game-runtime.js 換成可暫停的版本，暫停時不能停止回報。
  const nativeSetInterval = typeof global.setInterval === "function" ? global.setInterval.bind(global) : null;

  function isIdentity(value) {
    return Boolean(value) && typeof value.role === "string" && Array.isArray(value.logins);
  }

  /** 這個分頁的登入身分；沒有登入、內容壞掉或 sessionStorage 不能用時回傳 null。 */
  function identity() {
    try {
      const value = JSON.parse(sessionStorage.getItem(IDENTITY_KEY));
      return isIdentity(value) ? value : null;
    } catch (_err) {
      return null;
    }
  }

  function hasLogin() {
    return sessionStorage.getItem(IDENTITY_KEY) !== null;
  }

  // 隱私模式等情況下 localStorage 可能無法使用：一律視為沒有副本，退回各分頁各自登入。
  function readShared() {
    try {
      const value = JSON.parse(global.localStorage.getItem(SHARED_KEY));
      return value && typeof value.id === "string" && isIdentity(value.identity) ? value : null;
    } catch (_err) {
      return null;
    }
  }

  function tokensOf(value) {
    return value ? value.logins.map((login) => login && login.token) : [];
  }

  function removeShared() {
    try {
      global.localStorage.removeItem(SHARED_KEY);
    } catch (_err) {
      // localStorage 無法使用時本來就沒有副本。
    }
  }

  function newId() {
    return global.crypto && global.crypto.randomUUID
      ? global.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function tabId() {
    let id = sessionStorage.getItem(TAB_KEY);
    if (!id) {
      id = newId();
      sessionStorage.setItem(TAB_KEY, id);
    }
    return id;
  }

  function readAlive() {
    try {
      const value = JSON.parse(global.localStorage.getItem(ALIVE_KEY));
      return value && typeof value.id === "string" && value.tabs && typeof value.tabs === "object"
        ? value
        : null;
    } catch (_err) {
      return null;
    }
  }

  function writeAlive(value) {
    try {
      global.localStorage.setItem(ALIVE_KEY, JSON.stringify(value));
    } catch (_err) {
      // localStorage 無法使用時本來就沒有副本可共用。
    }
  }

  /** 最近 ALIVE_WINDOW_MS 內是否有這組登入的分頁回報過。 */
  function isAlive(shared) {
    const alive = readAlive();
    if (!alive || alive.id !== shared.id) return false;
    const now = Date.now();
    return Object.values(alive.tabs).some((at) => typeof at === "number" && now - at < ALIVE_WINDOW_MS);
  }

  /** 這個分頁用的是副本那組登入時，回報自己還開著；順便清掉太久沒回報的分頁。 */
  function beat() {
    const mine = sessionStorage.getItem(ID_KEY);
    if (!mine || !hasLogin()) return;
    const shared = readShared();
    if (!shared || shared.id !== mine) return;
    const now = Date.now();
    const alive = readAlive();
    const tabs = {};
    if (alive && alive.id === mine) {
      Object.entries(alive.tabs).forEach(([id, at]) => {
        if (typeof at === "number" && now - at < ALIVE_WINDOW_MS) tabs[id] = at;
      });
    }
    tabs[tabId()] = now;
    writeAlive({ id: mine, tabs, last: now });
  }

  /** 分頁關閉或換頁時移除自己；最後一個分頁關掉後，副本就不再被新分頁沿用。 */
  function dropTab() {
    if (keepOnLeave) return;
    const mine = sessionStorage.getItem(ID_KEY);
    const id = sessionStorage.getItem(TAB_KEY);
    const alive = readAlive();
    if (!mine || !id || !alive || alive.id !== mine || !(id in alive.tabs)) return;
    delete alive.tabs[id];
    // 記下最後有分頁開著的時間：分頁都關掉後，靠它判斷副本被丟下多久了。
    alive.last = Date.now();
    writeAlive(alive);
  }

  /** 這組登入最後一次有分頁回報或關閉的時間；查不到回傳 0。 */
  function lastSeen(shared) {
    const alive = readAlive();
    if (!alive || alive.id !== shared.id) return 0;
    const times = Object.values(alive.tabs).filter((at) => typeof at === "number");
    if (typeof alive.last === "number") times.push(alive.last);
    return times.length ? Math.max(...times) : 0;
  }

  /** 向後端登出這個 token，不等回應；離開頁面後照樣送出（keepalive）。 */
  function revoke(token) {
    if (typeof global.fetch !== "function" || typeof global.resolveApiBase !== "function") return;
    try {
      const request = global.fetch(`${global.resolveApiBase()}/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        keepalive: true,
      });
      // 登出失敗時副本仍已刪除；伺服器端的 token 閒置 30 分鐘後自己失效。
      if (request && typeof request.catch === "function") request.catch(() => {});
    } catch (_err) {
      // 同上。
    }
  }

  /**
   * 頁面載入時呼叫：副本已經很久沒有分頁在用，就刪除並向後端登出。
   * 這個分頁自己正在用的登入不算（同一個分頁換頁時，上一頁已經移除自己）。
   */
  function purgeAbandoned() {
    const shared = readShared();
    if (!shared) return;
    if (shared.id === sessionStorage.getItem(ID_KEY) && hasLogin()) return;
    if (Date.now() - lastSeen(shared) < ABANDONED_AFTER_MS) return;
    const tokens = tokensOf(shared.identity);
    removeShared();
    try {
      global.localStorage.removeItem(ALIVE_KEY);
    } catch (_err) {
      // localStorage 無法使用時本來就沒有副本。
    }
    tokens.forEach(revoke);
  }

  /**
   * Home 登入成功時呼叫：把這次登入的身分存進這個分頁，並存成副本給其他分頁使用。
   * 學生 { role: "student", mode: "single" | "double", logins: [{ token, account, currentDay }] }（雙人兩筆），
   * 老師 { role: "teacher", mode: "teacher", logins: [{ token }] }。
   * 只存後端給不了的：年級、個案編號、場域、老師名字等由 require-student.js 向 /auth/me 拿。
   * sessionStorage 寫不進去時 throw，由登入頁顯示錯誤。
   */
  function save(login) {
    sessionStorage.setItem(IDENTITY_KEY, JSON.stringify(login));
    const id = newId();
    try {
      // 先記「這組登入有分頁開著」，再寫副本：其他分頁收到副本的 storage 事件時，
      // 要能同時讀到這筆紀錄，停在登入頁的分頁才會跟著進入。
      const now = Date.now();
      global.localStorage.setItem(ALIVE_KEY, JSON.stringify({ id, tabs: { [tabId()]: now }, last: now }));
      global.localStorage.setItem(SHARED_KEY, JSON.stringify({ id, identity: login }));
    } catch (_err) {
      // 存不了副本時，這個分頁仍可正常使用，只是新分頁要重新登入。
      // 不記 ID_KEY：否則下一頁會因為「找不到副本」被當成已在別處登出，永遠進不去。
      sessionStorage.removeItem(ID_KEY);
      return;
    }
    sessionStorage.setItem(ID_KEY, id);
    beat();
    keepOnLeave = true;
  }

  /** 把副本複製到這個分頁的 sessionStorage（先清空舊內容）。沒有副本、或已沒有分頁開著時回傳 false。 */
  function copyShared(shared) {
    if (!shared || !isAlive(shared)) return false;
    const tab = sessionStorage.getItem(TAB_KEY);
    sessionStorage.clear();
    if (tab) sessionStorage.setItem(TAB_KEY, tab);
    sessionStorage.setItem(IDENTITY_KEY, JSON.stringify(shared.identity));
    sessionStorage.setItem(ID_KEY, shared.id);
    beat();
    return true;
  }

  /** 這個分頁還沒登入、但已有副本時複製過來（新分頁）。有複製回傳 true。 */
  function restore() {
    if (hasLogin()) return false;
    return copyShared(readShared());
  }

  /** 登入頁用：改用副本的登入（不論這個分頁原本是什麼），回傳角色；沒有可用的副本回傳 null。 */
  function adopt() {
    const shared = readShared();
    return copyShared(shared) ? shared.identity.role : null;
  }

  /** 這個分頁和副本裡的 token（去重）。登出、登入新帳號前全部登出，維持一個瀏覽器只有一組登入。 */
  function tokens() {
    const shared = readShared();
    return [...tokensOf(identity()), ...tokensOf(shared && shared.identity)].filter(
      (value, index, list) => value && list.indexOf(value) === index
    );
  }

  /**
   * 登出或登入失效時呼叫，要在清空 sessionStorage 之前：副本是這個分頁的登入才刪除。
   * 這個分頁的登入如果已經被別的分頁換掉，就不能刪掉別人的新登入。force 則一律刪除。
   */
  function forget(options) {
    const shared = readShared();
    if (!shared) return;
    if ((options && options.force) || shared.id === sessionStorage.getItem(ID_KEY)) {
      removeShared();
    }
  }

  /**
   * 這個分頁的登入是否已被別的分頁登出或換掉。
   * 沒有 ID_KEY 的分頁（登入時 localStorage 存不了副本）不判斷。
   */
  function isStale() {
    const mine = sessionStorage.getItem(ID_KEY);
    if (!mine || !hasLogin()) return false;
    const shared = readShared();
    return !shared || shared.id !== mine;
  }

  function leave() {
    // 先清空 sessionStorage：leave-confirm.js 看到沒有登入就不會跳出「確定離開嗎」擋住導頁。
    sessionStorage.clear();
    global.location.replace(homeHref);
  }

  // 頁面載入、從上一頁快取（bfcache）返回時檢查：分頁在背景被凍結或快取時收不到 storage 事件。
  function check() {
    if (!isStale()) return false;
    leave();
    return true;
  }

  global.addEventListener("storage", (event) => {
    // key 為 null 代表整個 localStorage 被清空。
    if (event.key !== SHARED_KEY && event.key !== null) return;
    if (isStale()) {
      leave();
      return;
    }
    if (!hasLogin() && readShared() && onSharedLogin) onSharedLogin();
  });
  global.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    // 從上一頁快取回到登入頁：之後再離開就照常移除自己。
    keepOnLeave = false;
    if (!check()) beat();
  });
  global.addEventListener("pagehide", dropTab);
  if (nativeSetInterval) nativeSetInterval(beat, BEAT_MS);

  global.WebGameLogin = {
    save,
    identity,
    restore,
    adopt,
    tokens,
    forget,
    revoke,
    /** 登入頁用：這個分頁還沒登入時，別的分頁登入成功就呼叫 callback。 */
    onSharedLogin(callback) {
      onSharedLogin = callback;
    },
  };

  purgeAbandoned();
  if (!isLoginPage) {
    // 已被別的分頁登出或換帳號時只回登入頁，不能接著把另一組登入複製進來。
    if (!check() && !restore()) beat();
  }
})(window);
