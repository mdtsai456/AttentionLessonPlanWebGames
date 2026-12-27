import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';
// Home 登入時存的身分（shared/login-share.js 的 save）。
const login = { role: 'student', mode: 'single', logins: [{ token: 't1', account: 'S0001', currentDay: 3 }] };
const student = { webgame_identity: JSON.stringify(login), login_share_id: 'id-1' };
const as = (identity) => ({ webgame_identity: typeof identity === 'string' ? identity : JSON.stringify(identity) });
const body = { role: 'student', grade: 'G1', caseId: 'S01', school: 'A', studentKey: 'G1_S01', expiresIn: 3600 };
async function guard({ storage = { ...student }, mode = 'single', role = 'student', response = body, status = 200, offline = false, storageThrows = false, DateImpl = Date } = {}) {
  const replaced = [], listeners = {}, style = {}, requests = [], delays = [], urls = [];
  const net = { offline, status: 0 };
  const document = {
    currentScript: { src: 'https://example.test/shared/require-student.js', dataset: { mode, role } },
    documentElement: { style, inert: false, dataset: {} }, readyState: 'complete',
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
  const dispatched = [];
  window.dispatchEvent = (event) => { dispatched.push(event.type); return true; };
  // 頁面上 login-share.js 比 require-student.js 早載入。
  const revoked = [];
  // forget() 刪共用副本；記下呼叫當時 sessionStorage 裡的編號（清空之後就找不到要刪哪一份）。
  const forgotten = [];
  window.WebGameLogin = {
    forget: () => forgotten.push(storage.login_share_id),
    revoke: (token) => revoked.push(token),
    // 同 login-share.js：讀不到或壞掉時是 null。
    identity() {
      try {
        const value = JSON.parse(sessionStorage.getItem('webgame_identity'));
        return value && typeof value.role === 'string' && Array.isArray(value.logins) ? value : null;
      } catch {
        return null;
      }
    },
  };
  const fetch = async (url, options) => { urls.push(url); requests.push(options.headers.Authorization); if (net.offline) throw new Error('offline'); if (net.status) return { ok: false, status: net.status, json: async () => ({}) }; return { ok: status === 200, status, json: async () => response }; };
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/require-student.js`, 'utf8'), { window, document, sessionStorage, URL, Date: DateImpl, AbortController, Event, fetch });
  await new Promise((resolve) => setImmediate(resolve));
  return { net, window, document, replaced, requests, urls, storage, delays, revoked, forgotten, dispatched, async restore() { listeners.pageshow.forEach((fn) => fn({ persisted: true })); await new Promise((resolve) => setImmediate(resolve)); } };
}
for (const [label, storage] of [['未登入', {}], ['身分資料壞掉', as('{')], ['缺角色', as({ ...login, role: '' })], ['缺 token', as({ ...login, logins: [{ ...login.logins[0], token: '' }] })], ['老師', as({ ...login, role: 'teacher' })], ['缺模式', as({ ...login, mode: '' })], ['單人卻有兩位', as({ ...login, logins: [...login.logins, ...login.logins] })]]) {
  test(`${label}拒絕啟動`, async () => { const result = await guard({ storage }); assert.equal(result.document.documentElement.inert, true); assert.match(result.replaced[0], /Home\/index.html/); assert.equal(result.requests.length, 0); });
}
test('真正學生驗證成功才解鎖', async () => { const result = await guard(); assert.equal(result.window.WebGameAuth.active, true); assert.deepEqual(result.requests, ['Bearer t1']); assert.equal(result.document.documentElement.inert, false); assert.equal(result.document.documentElement.dataset.gameMode, 'single'); assert.deepEqual(result.forgotten, []); assert.deepEqual(result.replaced, []); });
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
  const response = { role: 'teacher', teacherId: 7, teacherName: '吳老師', school: 'B', expiresIn: 3600 };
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
test('撤銷 token：先刪共用副本再清除本機登入，並向後端登出', async () => { const result = await guard({ status: 401 }); assert.deepEqual(result.storage, {}); assert.match(result.replaced[0], /auth=expired/); assert.deepEqual(result.revoked, ['t1']); assert.deepEqual(result.forgotten, ['id-1']); });
test('斷線保留登入與共用副本（別的分頁不受影響），並提示重試', async () => { const result = await guard({ offline: true }); assert.match(result.replaced[0], /auth=retry/); assert.equal(result.storage.webgame_identity, student.webgame_identity); assert.deepEqual(result.forgotten, []); assert.deepEqual(result.revoked, []); });
test('進錯模式回 Select', async () => { const result = await guard({ mode: 'double' }); assert.match(result.replaced[0], /Select\/index.html$/); });
test('bfcache 已登出不恢復遊戲', async () => { const result = await guard(); Object.keys(result.storage).forEach((key) => delete result.storage[key]); await result.restore(); assert.match(result.replaced[0], /Home/); assert.equal(result.document.documentElement.inert, true); assert.deepEqual(result.dispatched, []); });
test('bfcache 仍登入再次驗證，通過後才發 webgame:restored', async () => { const result = await guard(); assert.deepEqual(result.dispatched, []); await result.restore(); assert.deepEqual(result.dispatched, ['webgame:restored']); assert.equal(result.requests.length, 2); assert.equal(result.window.WebGameAuth.active, true); });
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

// 模擬裝置時鐘比伺服器快 skewMs。回應裡的 expiresAt 是伺服器時鐘的絕對時間，前端只用 expiresIn。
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
  const response = { ...body, expiresIn: 365 * 24 * 3600 };
  const result = await guard({ response });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(result.replaced, []);
  assert.equal(result.window.WebGameAuth.active, true);
  assert.ok(result.delays.every((ms) => ms <= MAX_TIMEOUT), `delays=${result.delays}`);
});

test('/auth/me 打同一個 origin 的 /api', async () => {
  const result = await guard();
  assert.deepEqual(result.urls, ['/api/auth/me']);
});

/** file 用 import 載入的檔案，含再往下 import 的（絕對路徑）。 */
function importsOf(file, found = new Set()) {
  for (const [, target] of fs.readFileSync(file, 'utf8').matchAll(/^(?:import\s[^'"]*|export\s*(?:\*|\{[^}]*\})\s*from\s*)['"](\.[^'"]+)['"]/gm)) {
    const next = path.resolve(path.dirname(file), target);
    if (found.has(next)) continue;
    found.add(next);
    importsOf(next, found);
  }
  return found;
}

const MODULE_PAGES = ['DAT', 'DCCS', 'EFT', 'TGame'].flatMap((game) => [`${game}/single.html`, `${game}/double.html`]);
for (const page of MODULE_PAGES) {
  test(`${page}：data-imports 列出 module 會載入的每個檔案，沒有多也沒有少`, () => {
    const html = fs.readFileSync(path.join(SITE_ROOT, page), 'utf8');
    const [, src, imports] = html.match(/data-src="([^"]+)" data-type="module"\s+data-imports="([^"]+)"/);
    const absolute = (href) => path.resolve(SITE_ROOT, path.dirname(page), href);
    assert.deepEqual(imports.split(' ').map(absolute).sort(), [...importsOf(absolute(src))].sort());
  });
}
