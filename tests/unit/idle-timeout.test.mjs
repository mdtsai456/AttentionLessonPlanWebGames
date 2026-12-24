// 閒置自動登出（require-student.js）：有操作就送 heartbeat 延長登入；本機到期時先問後端，真的失效才登出。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

const read = (file) => fs.readFileSync(`${SITE_ROOT}/${file}`, 'utf8');
const API_BASE = read('shared/api-base.js');
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Home 登入時存的身分（shared/login-share.js 的 save）。
const SINGLE = { webgame_identity: JSON.stringify({ role: 'student', mode: 'single', logins: [{ token: 't1', account: 'S0001', currentDay: 1 }] }) };
const DOUBLE = { webgame_identity: JSON.stringify({ role: 'student', mode: 'double', logins: [{ token: 's1', account: 'S0001', currentDay: 1 }, { token: 's2', account: 'S0002', currentDay: 1 }] }) };
const me = (expiresIn, caseId = 'S01') => ({ status: 200, body: { role: 'student', grade: 'G1', caseId, school: 'A', studentKey: `G1_${caseId}`, expiresIn } });
const ok = (expiresIn) => ({ status: 200, body: { expiresIn } });

/**
 * 載入 require-student.js 並完成首次驗證。clock 可手動前進；計時器只記錄、由測試決定何時執行。
 * respond(path, token) 回傳 { status, body }、'offline'（連線失敗）或 'hang'（一直沒回應）；
 * 回傳 null 時：/auth/me 剩 1800 秒、/auth/heartbeat 剩 1800 秒。
 */
async function load({ storage = { ...SINGLE }, respond = () => null } = {}) {
  const clock = { now: 1_000_000 };
  const timers = [], replaced = [], calls = [], listeners = [], revoked = [];
  const DateImpl = class extends Date { static now() { return clock.now; } };
  const sessionStorage = {
    getItem: (key) => (key in storage ? storage[key] : null),
    setItem: (key, value) => { storage[key] = String(value); },
    clear: () => Object.keys(storage).forEach((key) => delete storage[key]),
  };
  const document = {
    currentScript: { src: 'https://example.test/shared/require-student.js', dataset: { mode: 'select', role: 'student' } },
    documentElement: { style: {}, inert: false, dataset: {} }, readyState: 'complete', querySelectorAll: () => [],
  };
  const window = {
    location: { href: 'https://example.test/Select/index.html', pathname: '/Select/index.html', hostname: 'example.test', origin: 'https://example.test', replace: (url) => replaced.push(url) },
    setTimeout: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; },
    addEventListener: (name, fn, options) => listeners.push({ name, fn, options }),
    // 頁面上 login-share.js 比 require-student.js 早載入。
    WebGameLogin: {
      forget() {},
      revoke: (token) => revoked.push(token),
      identity: () => JSON.parse(sessionStorage.getItem('webgame_identity')),
    },
  };
  const fetch = async (url, options = {}) => {
    const path = new URL(url).pathname.replace(/^\/api/, '');
    const token = (options.headers?.Authorization || '').replace('Bearer ', '');
    calls.push({ path, token, method: options.method || 'GET' });
    const reply = respond(path, token) || (path === '/auth/me' ? me(1800, token === 's2' ? 'S02' : 'S01') : ok(1800));
    if (reply === 'offline') throw new TypeError('Failed to fetch');
    if (reply === 'hang') {
      // 一直沒回應；被 AbortController 取消時才 reject（和瀏覽器的 fetch 一樣）。
      return new Promise((_, reject) => {
        options.signal?.addEventListener('abort', () => reject(new Error('AbortError')));
      });
    }
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
  };
  vm.runInNewContext(API_BASE, { window });
  vm.runInNewContext(read('shared/require-student.js'), {
    // heartbeat 的間隔用 performance.now() 算（不受裝置時鐘調整影響），和 Date 走同一個假時鐘。
    window, document, sessionStorage, URL, Date: DateImpl, performance: { now: () => clock.now }, fetch, AbortController,
  });
  await settle();
  const pending = () => timers.filter((timer) => !timer.cleared);
  return {
    window, document, storage, timers, replaced, calls, listeners, revoked, clock, pending,
    // 依序執行 window 上這個事件的 capture 監聽；被 stopImmediatePropagation 擋下就停（驗證中的輸入攔截）。
    act(name = 'keydown') {
      let stopped = false;
      const event = { preventDefault() {}, stopImmediatePropagation() { stopped = true; } };
      for (const listener of listeners.filter((l) => l.name === name)) {
        if (stopped) break;
        listener.fn(event);
      }
    },
    // 到期計時（armExpiry 排的那一個）：首次驗證後唯一沒被清掉的計時器。
    fireExpiry() { const timer = pending().at(-1); timer.cleared = true; timer.fn(); },
    expiresIn: () => window.WebGameAuth.expiresAt - clock.now,
  };
}

// 規則

test('監聽鍵盤、滑鼠、觸控與捲動，用 capture 且 passive', async () => {
  const run = await load();
  for (const name of ['keydown', 'pointerdown', 'pointermove', 'touchstart', 'wheel', 'scroll']) {
    const listener = run.listeners.find((l) => l.name === name && typeof l.options === 'object');
    assert.ok(listener, `缺少 ${name}`);
    assert.deepEqual({ ...listener.options }, { capture: true, passive: true });
  }
});

test('到期計時每次最多等 15 秒：電腦睡醒後很快就發現已到期', async () => {
  const run = await load();
  assert.equal(run.pending().length, 1);
  assert.equal(run.pending()[0].ms, 15 * 1000);

  const short = await load({ respond: (path) => (path === '/auth/me' ? me(10) : null) });
  assert.equal(short.pending()[0].ms, 10 * 1000);
});

// heartbeat

test('有操作時送 heartbeat，依回應延長本機到期時間', async () => {
  const run = await load();
  run.clock.now += 10 * 60 * 1000; // 過了 10 分鐘，剩 20 分鐘

  run.act();
  await settle();

  assert.deepEqual(run.calls.slice(1).map((c) => [c.method, c.path]), [['POST', '/auth/heartbeat']]);
  assert.equal(run.expiresIn(), 1800 * 1000);
});

test('一分鐘內連續操作只送一次 heartbeat', async () => {
  const run = await load();
  const heartbeats = () => run.calls.filter((c) => c.path === '/auth/heartbeat').length;

  run.act('keydown');
  await settle();
  run.clock.now += 30 * 1000;
  run.act('pointermove');
  run.act('wheel');
  await settle();
  assert.equal(heartbeats(), 1);

  run.clock.now += 31 * 1000;
  run.act('touchstart');
  await settle();
  assert.equal(heartbeats(), 2);
});

test('沒有操作就不送 heartbeat（閒置才會到期）', async () => {
  const run = await load();
  run.clock.now += 20 * 60 * 1000;
  await settle();
  assert.deepEqual(run.calls.map((c) => c.path), ['/auth/me']);
});

test('heartbeat 卡住超過 15 秒就放棄，之後的操作可以再送', async () => {
  let hang = true;
  const run = await load({ respond: (path) => (path === '/auth/heartbeat' && hang ? 'hang' : null) });

  const before = run.timers.length;
  run.act();
  const timeout = run.timers.slice(before).find((t) => t.ms === 15 * 1000);
  assert.ok(timeout, '應該有 15 秒的請求逾時');
  timeout.fn();
  await settle();

  hang = false;
  run.clock.now += 61 * 1000;
  run.act();
  await settle();

  assert.deepEqual(run.calls.map((c) => c.path), ['/auth/me', '/auth/heartbeat', '/auth/heartbeat']);
  assert.equal(run.expiresIn(), 1800 * 1000);
});

test('上一個 heartbeat 還沒回應時不重複送', async () => {
  const run = await load({ respond: (path) => (path === '/auth/heartbeat' ? 'hang' : null) });

  run.act();
  run.clock.now += 61 * 1000; // 已超過間隔，但第一個還卡著
  run.act();
  await settle();

  assert.equal(run.calls.filter((c) => c.path === '/auth/heartbeat').length, 1);
});

test('雙人模式兩個 token 都送 heartbeat，到期時間取較早者', async () => {
  const run = await load({
    storage: { ...DOUBLE },
    respond: (path, token) => (path === '/auth/heartbeat' ? ok(token === 's1' ? 1800 : 1200) : null),
  });

  run.act();
  await settle();

  assert.deepEqual(run.calls.filter((c) => c.path === '/auth/heartbeat').map((c) => c.token).sort(), ['s1', 's2']);
  assert.equal(run.expiresIn(), 1200 * 1000);
});

test('heartbeat 回 401（例如已達 8 小時上限）時登出並回 Home', async () => {
  const run = await load({ respond: (path) => (path === '/auth/heartbeat' ? { status: 401 } : null) });

  run.act();
  await settle();

  assert.equal(run.replaced.length, 1);
  assert.match(run.replaced[0], /Home\/index\.html\?auth=expired/);
  assert.deepEqual(run.revoked, ['t1']);
  assert.deepEqual(run.storage, {});
});

test('heartbeat 連線失敗時不登出，也不改到期時間', async () => {
  const run = await load({ respond: (path) => (path === '/auth/heartbeat' ? 'offline' : null) });
  const before = run.window.WebGameAuth.expiresAt;

  run.act();
  await settle();

  assert.deepEqual(run.replaced, []);
  assert.equal(run.window.WebGameAuth.expiresAt, before);
});

test('未登入時操作不送 heartbeat', async () => {
  const run = await load({ storage: {} });
  run.act('pointermove');
  await settle();
  assert.equal(run.calls.length, 0);
});

test('重新驗證中（頁面 inert）的操作不送 heartbeat', async () => {
  let hang = false;
  const run = await load({ respond: (path) => (path === '/auth/me' && hang ? 'hang' : null) });
  hang = true;
  run.clock.now += 31 * 60 * 1000;
  run.fireExpiry();

  run.act('keydown');
  run.act('pointermove');
  await settle();

  assert.equal(run.calls.filter((c) => c.path === '/auth/heartbeat').length, 0);
});

// 本機到期

test('本機到期時先問後端；後端說還有效（別的分頁延長過）就不登出', async () => {
  let revalidated = false;
  const run = await load({ respond: (path) => (path === '/auth/me' && revalidated ? me(900) : null) });
  revalidated = true;
  run.clock.now += 31 * 60 * 1000;

  run.fireExpiry();
  await settle();

  assert.deepEqual(run.calls.map((c) => c.path), ['/auth/me', '/auth/me']);
  assert.deepEqual(run.replaced, []);
  assert.equal(run.window.WebGameAuth.active, true);
  assert.equal(run.expiresIn(), 900 * 1000);
});

test('本機到期、後端也說已失效（401）才登出', async () => {
  let revalidated = false;
  const run = await load({ respond: (path) => (path === '/auth/me' && revalidated ? { status: 401 } : null) });
  revalidated = true;
  run.clock.now += 31 * 60 * 1000;

  run.fireExpiry();
  await settle();

  assert.equal(run.replaced.length, 1);
  assert.match(run.replaced[0], /auth=expired/);
  assert.deepEqual(run.revoked, ['t1']);
});

test('本機到期時連不上後端：不登出、不作廢 token，30 秒後再問一次', async () => {
  let state = 'first';
  const run = await load({
    respond: (path) => (path !== '/auth/me' || state === 'first' ? null : state === 'offline' ? 'offline' : me(900)),
  });
  state = 'offline';
  run.clock.now += 31 * 60 * 1000;

  run.fireExpiry();
  await settle();

  assert.deepEqual(run.replaced, []);
  assert.deepEqual(run.revoked, []);
  assert.equal(run.storage.webgame_identity, SINGLE.webgame_identity);
  const retry = run.pending().at(-1);
  assert.equal(retry.ms, 30 * 1000);

  state = 'online';
  retry.cleared = true;
  retry.fn();
  await settle();

  assert.deepEqual(run.replaced, []);
  assert.equal(run.expiresIn(), 900 * 1000);
});

test('本機到期時連不上後端，之後後端說已失效（401）才登出', async () => {
  let state = 'first';
  const run = await load({
    respond: (path) => (path !== '/auth/me' || state === 'first' ? null : state === 'offline' ? 'offline' : { status: 401 }),
  });
  state = 'offline';
  run.clock.now += 31 * 60 * 1000;

  run.fireExpiry();
  await settle();
  assert.deepEqual(run.replaced, []);
  state = 'revoked';
  run.fireExpiry();
  await settle();

  assert.equal(run.replaced.length, 1);
  assert.match(run.replaced[0], /auth=expired/);
});

test('本機到期、雙人其中一位已失效就登出', async () => {
  let revalidated = false;
  const run = await load({
    storage: { ...DOUBLE },
    respond: (path, token) => (path === '/auth/me' && revalidated && token === 's2' ? { status: 401 } : null),
  });
  revalidated = true;
  run.clock.now += 31 * 60 * 1000;

  run.fireExpiry();
  await settle();

  assert.equal(run.replaced.length, 1);
  assert.deepEqual(run.revoked, ['s1', 's2']);
});

test('計時器提早觸發（還沒到期）時只重新排程，不問後端', async () => {
  const run = await load();
  run.clock.now += 5 * 60 * 1000;

  run.fireExpiry();
  await settle();

  assert.equal(run.calls.length, 1);
  assert.deepEqual(run.replaced, []);
  assert.equal(run.pending().length, 1);
  assert.equal(run.pending()[0].ms, 15 * 1000);
});
