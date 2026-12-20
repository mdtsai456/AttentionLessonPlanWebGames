// shared/login-share.js：同一個瀏覽器的分頁共用一組登入。
// 用 vm 模擬多個分頁：共用同一份 localStorage，各自有 sessionStorage；
// 跟瀏覽器一樣，localStorage 改變時只通知「其他」分頁（storage 事件）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

const SOURCE = fs.readFileSync(`${SITE_ROOT}/shared/login-share.js`, 'utf8');
const SHARED_KEY = 'webgame_login';
const ALIVE_KEY = 'webgame_login_alive';

const IDENTITY_KEY = 'webgame_identity';

// Home 登入時存的身分（save 的參數）。
const STUDENT = { role: 'student', mode: 'single', logins: [{ token: 's-token', account: 'S0001', currentDay: 3 }] };
/** 另一個帳號的單人登入。 */
const another = (account) => ({ ...STUDENT, logins: [{ token: `${account}-token`, account, currentDay: 3 }] });
const duo = (partnerToken) => ({ ...STUDENT, mode: 'double', logins: [...STUDENT.logins, { token: partnerToken, account: 'S0002', currentDay: 1 }] });

/** 這個分頁 sessionStorage 裡的登入身分；沒有時是 null。 */
const identityOf = (tab) => JSON.parse(tab.session.getItem(IDENTITY_KEY));
const roleOf = (tab) => (identityOf(tab) ? identityOf(tab).role : null);

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value); },
    removeItem: (key) => { delete data[key]; },
    clear: () => Object.keys(data).forEach((key) => delete data[key]),
  };
}

/** 一個瀏覽器：分頁共用 localStorage。 */
function browser({ localThrows = false } = {}) {
  const tabs = [];
  const shared = memoryStorage();
  const requests = [];
  function localFor(tab) {
    const notify = (key) => tabs
      .filter((other) => other !== tab && !other.closed)
      .forEach((other) => other.fire('storage', { key }));
    return {
      getItem: (key) => { if (localThrows) throw new Error('blocked'); return shared.getItem(key); },
      setItem: (key, value) => { if (localThrows) throw new Error('blocked'); shared.setItem(key, value); notify(key); },
      removeItem: (key) => { if (localThrows) throw new Error('blocked'); shared.removeItem(key); notify(key); },
    };
  }

  /** 開一個分頁並載入 login-share.js。session 是這個分頁原本的 sessionStorage 內容。 */
  function open({ page = 'Select', session = {}, manual = page === 'Home', without = [] } = {}) {
    const listeners = {};
    const tab = {
      replaced: [],
      closed: false,
      session: memoryStorage(session),
      fire(name, event) { (listeners[name] || []).forEach((fn) => fn(event)); },
    };
    const window = {
      location: { replace: (url) => tab.replaced.push(url) },
      addEventListener: (name, fn) => (listeners[name] ||= []).push(fn),
      localStorage: localFor(tab),
      crypto: globalThis.crypto,
      resolveApiBase: () => 'https://example.test/api',
      fetch: (url, options) => { requests.push({ url, options }); return Promise.resolve({}); },
    };
    const document = {
      currentScript: {
        src: `https://example.test/shared/login-share.js`,
        dataset: manual ? { restore: 'manual' } : {},
      },
    };
    without.forEach((name) => delete window[name]);
    tabs.push(tab);
    vm.runInNewContext(SOURCE, { window, document, sessionStorage: tab.session, URL, JSON });
    tab.login = window.WebGameLogin;
    return tab;
  }

  return { open, shared, requests };
}

/** 模擬 Home 登入成功：清空 sessionStorage 後呼叫 save(identity)。 */
function loginIn(tab, identity = STUDENT) {
  tab.session.clear();
  tab.login.save(identity);
}

// 存副本與新分頁

test('登入後存進這個分頁並存成副本：只存身分，不存各分頁自己的狀態', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  home.session.setItem('attention_fireworks_shown', '1');
  home.login.save(STUDENT);

  const saved = JSON.parse(b.shared.getItem(SHARED_KEY));
  assert.deepEqual(saved.identity, STUDENT);
  assert.deepEqual(Object.keys(saved).sort(), ['id', 'identity']);
  assert.deepEqual(identityOf(home), STUDENT);
  assert.deepEqual(home.login.identity(), STUDENT);
  assert.equal(typeof saved.id, 'string');
  assert.equal(home.session.getItem('login_share_id'), saved.id);
});

test('新分頁直接帶入登入，不用重新登入', () => {
  const b = browser();
  loginIn(b.open({ page: 'Home' }));

  const tab = b.open({ page: 'Select' });

  assert.deepEqual(identityOf(tab), STUDENT);
  assert.deepEqual(tab.replaced, []);
});

test('雙人登入兩位學生都會帶入', () => {
  const b = browser();
  loginIn(b.open({ page: 'Home' }), duo('s2-token'));

  const tab = b.open({ page: 'DCCS' });

  assert.deepEqual(identityOf(tab), duo('s2-token'));
});

test('老師登入也會帶入', () => {
  const b = browser();
  const teacher = { role: 'teacher', mode: 'teacher', logins: [{ token: 't-token' }] };
  loginIn(b.open({ page: 'Home' }), teacher);

  const tab = b.open({ page: 'Teacher_platform' });

  assert.deepEqual(identityOf(tab), teacher);
});

test('沒有副本時新分頁維持未登入（交給 require-student 導回登入頁）', () => {
  const b = browser();
  const tab = b.open({ page: 'Select' });

  assert.equal(roleOf(tab), null);
  assert.deepEqual(tab.replaced, []);
});

test('已登入的分頁重新整理時不會被副本覆蓋', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  // 分頁自己的狀態（例如煙火已顯示）重新整理後要保留。
  const tab = b.open({ page: 'Select', session: { ...home.session.data, attention_fireworks_shown: '1' } });

  assert.equal(tab.session.getItem('attention_fireworks_shown'), '1');
});

test('副本內容損毀時視為沒有登入', () => {
  const b = browser();
  b.shared.setItem(SHARED_KEY, '{not json');
  const tab = b.open({ page: 'Select' });

  assert.equal(roleOf(tab), null);
});

test('副本只寫入登入身分，不會寫入其他 key', () => {
  const b = browser();
  b.shared.setItem(SHARED_KEY, JSON.stringify({ id: 'x', identity: STUDENT, evil: '1' }));
  b.shared.setItem(ALIVE_KEY, JSON.stringify({ id: 'x', tabs: { other: Date.now() } }));
  const tab = b.open({ page: 'Select' });

  assert.equal(tab.session.getItem('evil'), null);
  assert.equal(roleOf(tab), 'student');
});

// 登出、失效、換帳號

test('一個分頁登出，其他分頁回登入頁並清掉登入', () => {
  const b = browser();
  const a = b.open({ page: 'Home' });
  loginIn(a);
  const other = b.open({ page: 'TGame/single.html' });

  a.login.forget();
  a.session.clear();

  assert.equal(b.shared.getItem(SHARED_KEY), null);
  assert.deepEqual(other.replaced, ['https://example.test/Home/index.html']);
  assert.equal(roleOf(other), null);
});

test('別的分頁換了帳號，舊分頁回登入頁', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  const game = b.open({ page: 'EFT_single' });

  loginIn(b.open({ page: 'Home' }), another('S0002'));

  assert.equal(game.replaced.length, 1);
  assert.equal(identityOf(game), null);
});

test('副本已被別的分頁換掉時，舊分頁的 forget 不能刪掉新登入', () => {
  const b = browser();
  const old = b.open({ page: 'Home' });
  loginIn(old);
  const oldSession = { ...old.session.data };
  const fresh = b.open({ page: 'Home' });
  loginIn(fresh, another('S0002'));
  // 舊分頁在背景沒收到事件（例如被凍結），之後才發現登入失效。
  const stale = b.open({ page: 'Select', session: oldSession, manual: true });

  stale.login.forget();

  assert.equal(JSON.parse(b.shared.getItem(SHARED_KEY)).identity.logins[0].account, 'S0002');
});

test('forget({ force: true }) 一律刪除副本', () => {
  const b = browser();
  loginIn(b.open({ page: 'Home' }));
  const other = b.open({ page: 'Home' });

  other.login.forget({ force: true });

  assert.equal(b.shared.getItem(SHARED_KEY), null);
});

test('沒登入的分頁收到登出事件時不導頁', () => {
  const b = browser();
  const a = b.open({ page: 'Home' });
  loginIn(a);
  const idle = b.open({ page: 'Home' });

  a.login.forget();

  assert.deepEqual(idle.replaced, []);
});

test('沒有登入 id 的分頁（登入時存不了副本）不判斷是否被換掉', () => {
  const b = browser();
  const legacy = b.open({ page: 'Select', session: { [IDENTITY_KEY]: JSON.stringify(STUDENT) } });
  loginIn(b.open({ page: 'Home' }), another('S0002'));

  assert.deepEqual(legacy.replaced, []);
  assert.equal(identityOf(legacy).logins[0].account, 'S0001');
});

test('整個 localStorage 被清空（key 為 null）也視為登出', () => {
  const b = browser();
  const a = b.open({ page: 'Home' });
  loginIn(a);
  const other = b.open({ page: 'Select' });

  b.shared.removeItem(SHARED_KEY);
  other.fire('storage', { key: null });

  assert.equal(other.replaced.length, 1);
});

test('無關的 localStorage key 改變不影響登入', () => {
  const b = browser();
  loginIn(b.open({ page: 'Home' }));
  const other = b.open({ page: 'Select' });

  other.fire('storage', { key: 'dccs_outbox_1' });

  assert.deepEqual(other.replaced, []);
});

// 錯過事件：開啟時與從 bfcache 返回時檢查

test('分頁重新載入時發現登入已在別處登出，回登入頁', () => {
  const b = browser();
  const a = b.open({ page: 'Home' });
  loginIn(a);
  const saved = { ...a.session.data };
  a.login.forget();

  const reopened = b.open({ page: 'Select', session: saved });

  assert.equal(reopened.replaced.length, 1);
  assert.equal(roleOf(reopened), null);
});

test('從 bfcache 返回時發現帳號已換，回登入頁', () => {
  const b = browser();
  const a = b.open({ page: 'Home' });
  loginIn(a);
  const cached = b.open({ page: 'Select' });
  cached.closed = true; // 在 bfcache 裡收不到 storage 事件
  loginIn(b.open({ page: 'Home' }), another('S0002'));
  assert.deepEqual(cached.replaced, []);

  cached.closed = false;
  cached.fire('pageshow', { persisted: true });

  assert.equal(cached.replaced.length, 1);
});

test('一般 pageshow（非 bfcache）不重複檢查', () => {
  const b = browser();
  loginIn(b.open({ page: 'Home' }));
  const tab = b.open({ page: 'Select' });

  tab.fire('pageshow', { persisted: false });

  assert.deepEqual(tab.replaced, []);
});

// 登入頁

test('登入頁不自動帶入，由 adopt() 決定', () => {
  const b = browser();
  loginIn(b.open({ page: 'Home' }));

  const home = b.open({ page: 'Home' });
  assert.equal(roleOf(home), null);

  assert.equal(home.login.adopt(), 'student');
  assert.deepEqual(identityOf(home), STUDENT);
});

test('adopt() 沒有副本時回傳 null，不動 sessionStorage', () => {
  const b = browser();
  const home = b.open({ page: 'Home', session: { keep: '1' } });

  assert.equal(home.login.adopt(), null);
  assert.equal(home.session.getItem('keep'), '1');
});

test('登入頁停留時，別的分頁登入成功會通知', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  let notified = 0;
  home.login.onSharedLogin(() => { notified += 1; });

  loginIn(b.open({ page: 'Home' }));

  assert.equal(notified, 1);
});

test('tokens() 回傳這個分頁與副本中的 token（去重）', () => {
  const b = browser();
  loginIn(b.open({ page: 'Home' }), duo('s2-token'));
  const tab = b.open({ page: 'Home', session: { [IDENTITY_KEY]: JSON.stringify(another('S0009')) } });

  assert.deepEqual([...tab.login.tokens()], ['S0009-token', 's-token', 's2-token']);
  assert.deepEqual([...b.open({ page: 'Select' }).login.tokens()], ['s-token', 's2-token']);
});

test('tokens() 沒有登入也沒有副本時回傳空陣列', () => {
  assert.deepEqual([...browser().open({ page: "Home" }).login.tokens()], []);
});

test('identity()：沒有登入或內容壞掉時是 null', () => {
  assert.equal(browser().open({ page: 'Home' }).login.identity(), null);
  assert.equal(browser().open({ page: 'Home', session: { [IDENTITY_KEY]: '{' } }).login.identity(), null);
  assert.equal(browser().open({ page: 'Home', session: { [IDENTITY_KEY]: '{"role":"student"}' } }).login.identity(), null);
});

// localStorage 無法使用

test('localStorage 無法使用時，登入仍可在原分頁使用', () => {
  const b = browser({ localThrows: true });
  const home = b.open({ page: 'Home' });

  assert.doesNotThrow(() => loginIn(home));
  assert.equal(roleOf(home), 'student');
  // 沒有副本，只有這個分頁自己的。
  assert.deepEqual([...home.login.tokens()], ['s-token']);
  assert.doesNotThrow(() => home.login.forget());
});

test('localStorage 無法使用時，新分頁維持未登入且不報錯', () => {
  const b = browser({ localThrows: true });
  const tab = b.open({ page: 'Select' });

  assert.equal(roleOf(tab), null);
  assert.deepEqual(tab.replaced, []);
});

// 只在還有分頁開著時共用（瀏覽器全關後，下一位要重新登入）

test('登入的分頁都關閉（pagehide）後，新分頁不沿用登入', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  // 登入後同一個分頁換到 Select：登入頁離開時保留自己，由 Select 接著回報。
  home.fire('pagehide', {});
  home.closed = true;
  const first = b.open({ page: 'Select', session: { ...home.session.data } });
  const select = b.open({ page: 'Select' }); // 新分頁：自動沿用登入，有自己的分頁 id
  assert.equal(roleOf(select), 'student');
  first.fire('pagehide', {});
  first.closed = true;
  select.fire('pagehide', {});
  select.closed = true;

  const next = b.open({ page: 'Select' });

  assert.equal(roleOf(next), null);
  assert.equal(next.replaced.length, 0);
});

test('登入頁存好副本、換到下一頁的空檔裡，被導回登入頁的其他分頁仍會跟著進入', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  home.fire('pagehide', {}); // 換到 Select，下一頁還沒載入、還沒回報
  home.closed = true;

  const other = b.open({ page: 'Home' });

  assert.equal(other.login.adopt(), 'student');
});

test('還有一個分頁開著時，新分頁照常沿用', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  const select = b.open({ page: 'Select' }); // 新分頁：自動沿用登入，有自己的分頁 id
  assert.equal(roleOf(select), 'student');
  home.fire('pagehide', {});
  home.closed = true;

  const next = b.open({ page: 'Select' });

  assert.equal(roleOf(next), 'student');
  assert.equal(select.replaced.length, 0);
});

test('瀏覽器當掉（沒有 pagehide）時，超過 30 秒沒回報就不再沿用', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  const alive = JSON.parse(b.shared.getItem(ALIVE_KEY));
  Object.keys(alive.tabs).forEach((id) => { alive.tabs[id] = Date.now() - 31 * 1000; });
  b.shared.setItem(ALIVE_KEY, JSON.stringify(alive));
  home.closed = true;

  const next = b.open({ page: 'Select' });
  const login = b.open({ page: 'Home' });

  assert.equal(roleOf(next), null);
  assert.equal(login.login.adopt(), null);
});

test('沒人沿用的舊副本不會被刪掉：背景分頁只是暫時沒回報，不能因此被登出', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  const alive = JSON.parse(b.shared.getItem(ALIVE_KEY));
  Object.keys(alive.tabs).forEach((id) => { alive.tabs[id] = Date.now() - 60 * 1000; });
  b.shared.setItem(ALIVE_KEY, JSON.stringify(alive));

  b.open({ page: 'Select' });

  assert.ok(b.shared.getItem(SHARED_KEY));
  assert.equal(home.replaced.length, 0);
});

test('localStorage 寫不進去時，換到下一頁也不會被當成已在別處登出', () => {
  const b = browser({ localThrows: true });
  const home = b.open({ page: 'Home' });
  loginIn(home);

  const next = b.open({ page: 'Select', session: { ...home.session.data } });

  assert.equal(next.replaced.length, 0);
  assert.equal(roleOf(next), 'student');
});

test('載入時發現已被換帳號：只回登入頁，不把新帳號複製進這個分頁', () => {
  const b = browser();
  const first = b.open({ page: 'Home' });
  loginIn(first);
  const oldSession = { ...first.session.data };
  const other = b.open({ page: 'Home' });
  loginIn(other, another('S0002'));

  const stale = b.open({ page: 'Select', session: oldSession });

  assert.equal(stale.replaced.length, 1);
  assert.equal(roleOf(stale), null);
});

// 被丟下的副本：刪除並向後端登出

/** 把這組登入最後一次回報的時間往前調，模擬所有分頁已經很久沒動靜。 */
function silentFor(b, ms, { closeTabs = true } = {}) {
  const alive = JSON.parse(b.shared.getItem(ALIVE_KEY));
  const at = Date.now() - ms;
  alive.tabs = closeTabs ? {} : Object.fromEntries(Object.keys(alive.tabs).map((id) => [id, at]));
  alive.last = at;
  b.shared.setItem(ALIVE_KEY, JSON.stringify(alive));
}

function loggedOutTokens(b) {
  return b.requests
    .filter(({ url, options }) => url === 'https://example.test/api/auth/logout' && options.method === 'POST')
    .map(({ options }) => options.headers.Authorization);
}

test('分頁都關掉很久以後，下一位打開登入頁：副本刪除，token 向後端登出', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  home.fire('pagehide', {});
  home.closed = true;
  silentFor(b, 4 * 60 * 1000);

  const next = b.open({ page: 'Home' });

  assert.equal(b.shared.getItem(SHARED_KEY), null);
  assert.equal(b.shared.getItem(ALIVE_KEY), null);
  assert.deepEqual(loggedOutTokens(b), ['Bearer s-token']);
  assert.equal(next.login.adopt(), null);
});

test('被丟下的雙人登入：兩位學生的 token 都登出', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home, duo('p-token'));
  home.closed = true;
  silentFor(b, 4 * 60 * 1000);

  b.open({ page: 'Select' });

  assert.deepEqual(loggedOutTokens(b).sort(), ['Bearer p-token', 'Bearer s-token']);
});

test('剛關掉分頁不久：副本留著、不登出，只是新分頁不沿用', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  home.fire('pagehide', {});
  home.closed = true;
  silentFor(b, 60 * 1000);

  const next = b.open({ page: 'Select' });

  assert.ok(b.shared.getItem(SHARED_KEY));
  assert.deepEqual(loggedOutTokens(b), []);
  assert.equal(roleOf(next), null);
});

test('同一個分頁換到下一頁：上一頁已移除自己，仍不會把自己的登入刪掉', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  home.fire('pagehide', {});
  home.closed = true;
  silentFor(b, 10 * 60 * 1000);

  const next = b.open({ page: 'Select', session: { ...home.session.data } });

  assert.ok(b.shared.getItem(SHARED_KEY));
  assert.deepEqual(loggedOutTokens(b), []);
  assert.equal(next.replaced.length, 0);
});

test('背景分頁被瀏覽器放慢到一分鐘回報一次：不會被登出', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  silentFor(b, 90 * 1000, { closeTabs: false });

  b.open({ page: 'Select' });

  assert.ok(b.shared.getItem(SHARED_KEY));
  assert.deepEqual(loggedOutTokens(b), []);
  assert.equal(home.replaced.length, 0);
});

test('後端位址或 fetch 不可用時，仍刪除被丟下的副本且不報錯', () => {
  const b = browser();
  const home = b.open({ page: 'Home' });
  loginIn(home);
  home.closed = true;
  silentFor(b, 4 * 60 * 1000);

  b.open({ page: 'Select', without: ['fetch', 'resolveApiBase'] });

  assert.equal(b.shared.getItem(SHARED_KEY), null);
});
