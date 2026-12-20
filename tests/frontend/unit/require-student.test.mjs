import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../site.mjs';
const API_BASE = fs.readFileSync(`${SITE_ROOT}/shared/api-base.js`, 'utf8');
// Home 登入時存的身分（shared/login-share.js 的 save）。
const login = { role: 'student', mode: 'single', logins: [{ token: 't1', account: 'S0001', currentDay: 3 }] };
const student = { webgame_identity: JSON.stringify(login) };
const as = (identity) => ({ webgame_identity: typeof identity === 'string' ? identity : JSON.stringify(identity) });
const body = { role: 'student', grade: 'G1', caseId: 'S01', school: 'A', studentKey: 'G1_S01', expiresAt: new Date(Date.now() + 3600000).toISOString() };
async function guard({ storage = { ...student }, mode = 'single', role = 'student', response = body, status = 200, offline = false, storageThrows = false, DateImpl = Date } = {}) {
  const replaced = [], listeners = {}, style = {}, requests = [], delays = [], urls = [];
  const net = { offline, status: 0 };
  const document = {
    currentScript: { src: 'https://example.test/shared/require-student.js', dataset: { mode, role } },
    documentElement: { style, inert: false }, readyState: 'complete',
    querySelectorAll: () => [],
  };
  const sessionStorage = {
    getItem: (key) => { if (storageThrows) throw new Error('storage disabled'); return storage[key] || null; },
    setItem: (key, value) => storage[key] = value,
    clear: () => Object.keys(storage).forEach((key) => delete storage[key]),
  };
  const window = {
    location: { href: 'https://example.test/game/index.html', hostname: 'example.test', pathname: '/game/index.html', origin: 'https://example.test', replace: (url) => replaced.push(url) },
    addEventListener: (name, fn) => (listeners[name] ||= []).push(fn),
    setTimeout: (fn, ms) => { delays.push(ms); const timer = setTimeout(fn, ms); timer.unref(); return timer; }, clearTimeout,
  };
  // 頁面上 login-share.js 比 require-student.js 早載入。
  const revoked = [];
  window.WebGameLogin = {
    forget() {},
    revoke: (token) => revoked.push(token),
    // 同 login-share.js：讀不到或壞掉時是 null。
    identity() {
      try {
        const value = JSON.parse(sessionStorage.getItem('webgame_identity'));
        return value && typeof value.role === 'string' && Array.isArray(value.logins) ? value : null;
      } catch (_err) {
        return null;
      }
    },
  };
  const fetch = async (url, options) => { urls.push(url); requests.push(options.headers.Authorization); if (net.offline) throw new Error('offline'); if (net.status) return { ok: false, status: net.status, json: async () => ({}) }; return { ok: status === 200, status, json: async () => response }; };
  vm.runInNewContext(API_BASE, { window });
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/require-student.js`, 'utf8'), { window, document, sessionStorage, URL, Date: DateImpl, AbortController, fetch });
  await new Promise((resolve) => setImmediate(resolve));
  return { net, window, document, replaced, requests, urls, storage, delays, revoked, async restore() { listeners.pageshow.forEach((fn) => fn({ persisted: true })); await new Promise((resolve) => setImmediate(resolve)); } };
}
for (const [label, storage] of [['未登入', {}], ['身分資料壞掉', as('{')], ['缺角色', as({ ...login, role: '' })], ['缺 token', as({ ...login, logins: [{ ...login.logins[0], token: '' }] })], ['老師', as({ ...login, role: 'teacher' })], ['缺模式', as({ ...login, mode: '' })], ['單人卻有兩位', as({ ...login, logins: [...login.logins, ...login.logins] })]]) {
  test(`${label}拒絕啟動`, async () => { const result = await guard({ storage }); assert.equal(result.document.documentElement.inert, true); assert.match(result.replaced[0], /Home\/index.html/); assert.equal(result.requests.length, 0); });
}
test('真正學生驗證成功才解鎖', async () => { const result = await guard(); assert.equal(result.window.WebGameAuth.active, true); assert.deepEqual(result.requests, ['Bearer t1']); assert.equal(result.document.documentElement.inert, false); });
test('學生不能以 teacher 模式啟動選單', async () => { const result = await guard({ mode: 'select', storage: as({ ...login, mode: 'teacher' }) }); assert.equal(result.requests.length, 0); assert.match(result.replaced[0], /Home/); });
test('雙人缺搭檔拒絕啟動', async () => { const result = await guard({ mode: 'double', storage: as({ ...login, mode: 'double' }) }); assert.equal(result.requests.length, 0); assert.match(result.replaced[0], /Home/); });
test('後端角色不符清除本機登入', async () => { const result = await guard({ response: { ...body, role: 'teacher' } }); assert.equal(Object.keys(result.storage).length, 0); });
test('players()：登入時存的 token、帳號、第幾天，加上 /auth/me 的身分', async () => {
  const result = await guard();
  assert.deepEqual({ ...result.window.WebGameAuth.players()[0] }, { slot: 1, token: 't1', account: 'S0001', currentDay: 3, studentKey: 'G1_S01', grade: 'G1', caseId: 'S01', school: 'A' });
  assert.equal(result.window.WebGameAuth.mode, 'single');
  assert.equal(result.window.WebGameAuth.teacher(), null);
});
test('players()：雙人依登入順序是 slot 1、2', async () => {
  const double = { ...login, mode: 'double', logins: [...login.logins, { token: 't2', account: 'S0002', currentDay: 1 }] };
  const result = await guard({ mode: 'double', storage: as(double) });
  assert.deepEqual(result.requests, ['Bearer t1', 'Bearer t2']);
  assert.deepEqual(result.window.WebGameAuth.players().map(({ slot, token, account, currentDay }) => [slot, token, account, currentDay]), [[1, 't1', 'S0001', 3], [2, 't2', 'S0002', 1]]);
});
test('teacher()：老師頁用 /auth/me 的名字與場域', async () => {
  const teacher = { role: 'teacher', mode: 'teacher', logins: [{ token: 'tt' }] };
  const response = { role: 'teacher', teacherId: 7, teacherName: '吳老師', school: 'B', expiresAt: body.expiresAt };
  const result = await guard({ role: 'teacher', mode: 'select', storage: as(teacher), response });
  assert.deepEqual({ ...result.window.WebGameAuth.teacher() }, { token: 'tt', teacherId: 7, teacherName: '吳老師', school: 'B' });
  assert.deepEqual([...result.window.WebGameAuth.players()], []);
});
test('驗證完成前 players() 是空陣列、mode 是 null', async () => {
  const result = await guard({ offline: true });
  assert.deepEqual([...result.window.WebGameAuth.players()], []);
  assert.equal(result.window.WebGameAuth.mode, null);
});
test('signedIn：sessionStorage 清空（登出中）後是 false', async () => {
  const result = await guard();
  assert.equal(result.window.WebGameAuth.signedIn, true);
  Object.keys(result.storage).forEach((key) => delete result.storage[key]);
  assert.equal(result.window.WebGameAuth.signedIn, false);
});
test('撤銷 token 清除本機登入，並向後端登出', async () => { const result = await guard({ status: 401 }); assert.deepEqual(result.storage, {}); assert.match(result.replaced[0], /auth=expired/); assert.deepEqual(result.revoked, ['t1']); });
test('斷線保留登入並提示重試', async () => { const result = await guard({ offline: true }); assert.match(result.replaced[0], /auth=retry/); assert.equal(result.storage.webgame_identity, student.webgame_identity); });
test('進錯模式回 Select', async () => { const result = await guard({ mode: 'double' }); assert.match(result.replaced[0], /Select\/index.html$/); });
test('bfcache 已登出不恢復遊戲', async () => { const result = await guard(); Object.keys(result.storage).forEach((key) => delete result.storage[key]); await result.restore(); assert.match(result.replaced[0], /Home/); assert.equal(result.document.documentElement.inert, true); });
test('bfcache 仍登入再次驗證', async () => { const result = await guard(); await result.restore(); assert.equal(result.requests.length, 2); assert.equal(result.window.WebGameAuth.active, true); });
test('sessionStorage 不可用時仍回 Home', async () => { const result = await guard({ storageThrows: true }); assert.match(result.replaced[0], /Home/); });

// 遊戲玩到一半登入到期、剛好連不上後端：不能把學生導走（這一關的成績會沒了），恢復頁面晚點再問。
test('到期重新驗證時斷線：留在頁面、不清登入，30 秒後再問', async () => {
  const result = await guard();
  result.net.offline = true;
  await result.window.WebGameAuth.revalidate();
  assert.deepEqual(result.replaced, []);
  assert.equal(result.storage.webgame_identity, student.webgame_identity);
  assert.equal(result.document.documentElement.inert, false);
  assert.equal(result.window.WebGameAuth.active, true);
  assert.equal(result.delays.at(-1), 30000);
});
test('到期重新驗證時後端回 401：照常清掉登入回 Home', async () => {
  const result = await guard();
  result.net.status = 401;
  await result.window.WebGameAuth.revalidate();
  assert.match(result.replaced[0], /auth=expired/);
  assert.deepEqual(result.storage, {});
});
test('從 bfcache 返回時斷線：仍導回 Home，不顯示沒驗證過的頁面', async () => {
  const result = await guard();
  result.net.offline = true;
  await result.restore();
  assert.match(result.replaced[0], /auth=retry/);
  assert.equal(result.document.documentElement.inert, true);
});

// 模擬裝置時鐘比伺服器快 skewMs；expiresAt 是伺服器時鐘的絕對時間。
function skewedDate(skewMs) {
  return class extends Date { static now() { return Date.now() + skewMs; } };
}
const MAX_TIMEOUT = 2 ** 31 - 1;
test('裝置時鐘快 2 小時：依 expiresIn 以本機時間計算到期，不會一登入就被登出', async () => {
  const DateImpl = skewedDate(2 * 3600000);
  const response = { ...body, expiresAt: new Date(Date.now() + 3600000).toISOString(), expiresIn: 3600 };
  const result = await guard({ response, DateImpl });
  assert.deepEqual(result.replaced, []);
  assert.equal(result.window.WebGameAuth.active, true);
  const expiresAt = result.window.WebGameAuth.expiresAt;
  assert.ok(Math.abs(expiresAt - (DateImpl.now() + 3600000)) < 2000, `expiresAt=${expiresAt}`);
});
test('裝置時鐘快 30 分鐘：剩餘時間仍是完整的 expiresIn', async () => {
  const DateImpl = skewedDate(30 * 60000);
  const response = { ...body, expiresAt: new Date(Date.now() + 3600000).toISOString(), expiresIn: 3600 };
  const result = await guard({ response, DateImpl });
  const remaining = result.window.WebGameAuth.expiresAt - DateImpl.now();
  assert.ok(remaining > 3590000, `remaining=${remaining}`);
});
test('expiresIn 為 0 視同已過期', async () => {
  const result = await guard({ response: { ...body, expiresIn: 0 } });
  assert.match(result.replaced[0], /auth=expired/);
});
test('舊後端沒有 expiresIn 時沿用 expiresAt', async () => {
  const expiresAt = Date.now() + 1800000;
  const result = await guard({ response: { ...body, expiresAt: new Date(expiresAt).toISOString() } });
  assert.equal(result.window.WebGameAuth.active, true);
  assert.equal(result.window.WebGameAuth.expiresAt, expiresAt);
});
test('expiresIn 每次 /auth/me 都不同，不算身分改變', async () => {
  let remaining = 3600;
  const response = { ...body };
  Object.defineProperty(response, 'expiresIn', { enumerable: true, get: () => remaining-- });
  const result = await guard({ response });
  await result.restore();
  assert.deepEqual(result.replaced, []);
  assert.equal(result.window.WebGameAuth.active, true);
});
test('到期時間超過 setTimeout 上限（約 24.8 天）時不會溢位而立刻登出', async () => {
  const response = { ...body, expiresAt: '2099-01-01T00:00:00.000Z' };
  const result = await guard({ response });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(result.replaced, []);
  assert.equal(result.window.WebGameAuth.active, true);
  assert.ok(result.delays.every((ms) => ms <= MAX_TIMEOUT), `delays=${result.delays}`);
});

test('/auth/me 打同一個 origin 的 /api', async () => {
  const result = await guard();
  assert.deepEqual(result.urls, ['https://example.test/api/auth/me']);
});
