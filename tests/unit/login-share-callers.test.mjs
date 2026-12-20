// 呼叫 login-share.js 的地方：登入失效／到期時要刪除共用副本，連線逾時不刪；
// 登出時登出 WebGameLogin.tokens()（含共用副本的 token）。用假的 WebGameLogin 記錄呼叫。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

const read = (file) => fs.readFileSync(`${SITE_ROOT}/${file}`, 'utf8');
const API_BASE = read('shared/api-base.js');

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value); },
    clear: () => Object.keys(data).forEach((key) => delete data[key]),
  };
}

/** 假的 WebGameLogin：記錄 forget 被呼叫時，sessionStorage 是否還沒清空，以及向後端登出了哪些 token。 */
function fakeLogin(sessionStorage, tokens = []) {
  const calls = [];
  const revoked = [];
  return {
    calls,
    revoked,
    forget: (options) => calls.push({ options, idStillThere: sessionStorage.getItem('login_share_id') }),
    revoke: (token) => revoked.push(token),
    identity: () => JSON.parse(sessionStorage.getItem('webgame_identity')),
    tokens: () => tokens,
  };
}

const STUDENT = {
  webgame_identity: JSON.stringify({ role: 'student', mode: 'single', logins: [{ token: 't1', account: 'S0001', currentDay: 1 }] }),
  login_share_id: 'id-1',
};
const ME = { role: 'student', grade: 'G1', caseId: 'S01', school: 'A', studentKey: 'G1_S01', expiresIn: 3600 };

async function runGuard({ status = 200, offline = false, response = ME } = {}) {
  const sessionStorage = memoryStorage(STUDENT);
  const login = fakeLogin(sessionStorage);
  const replaced = [];
  const window = {
    WebGameLogin: login,
    location: { href: 'https://example.test/Select/index.html', hostname: 'example.test', pathname: '/Select/index.html', origin: 'https://example.test', replace: (url) => replaced.push(url) },
    addEventListener: () => {},
    setTimeout: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref(); return timer; },
    clearTimeout,
  };
  const document = {
    currentScript: { src: 'https://example.test/shared/require-student.js', dataset: { role: 'student', mode: 'select' } },
    documentElement: { style: {}, inert: false, dataset: {} }, readyState: 'complete', querySelectorAll: () => [],
  };
  const fetch = async () => {
    if (offline) throw new Error('offline');
    return { ok: status === 200, status, json: async () => response };
  };
  vm.runInNewContext(API_BASE, { window });
  vm.runInNewContext(read('shared/require-student.js'), { window, document, sessionStorage, URL, Date, AbortController, fetch });
  await new Promise((resolve) => setImmediate(resolve));
  return { login, sessionStorage, replaced };
}

test('require-student：登入失效（401）時刪除共用副本，且在清空 sessionStorage 之前', async () => {
  const run = await runGuard({ status: 401 });

  assert.equal(run.login.calls.length, 1);
  assert.equal(run.login.calls[0].idStillThere, 'id-1');
  assert.equal(run.sessionStorage.getItem('webgame_identity'), null);
  assert.match(run.replaced[0], /auth=expired/);
  // 和其他 API 的 401 同一種處理：向後端登出這組登入。
  assert.deepEqual(run.login.revoked, ['t1']);
});

test('require-student：連線失敗（retry）不刪共用副本，其他分頁不受影響', async () => {
  const run = await runGuard({ offline: true });

  assert.equal(run.login.calls.length, 0);
  assert.deepEqual(run.login.revoked, []);
  assert.match(run.replaced[0], /auth=retry/);
});

test('require-student：驗證成功不刪共用副本', async () => {
  const run = await runGuard();

  assert.equal(run.login.calls.length, 0);
  assert.deepEqual(run.replaced, []);
});

test('logoutAll：登出 WebGameLogin.tokens() 的每個 token（含其他分頁共用的）', async () => {
  const sessionStorage = memoryStorage();
  const loggedOut = [];
  const window = { location: { pathname: '/', hostname: 'example.test', origin: 'https://example.test' }, WebGameLogin: fakeLogin(sessionStorage, ['a', 'b']) };
  const fetch = async (url, options) => { loggedOut.push([url, options.headers.Authorization]); return {}; };
  vm.runInNewContext(API_BASE, { window });
  vm.runInNewContext(read('shared/api.js'), { window, sessionStorage, fetch });

  await window.WebGameApi.logoutAll();

  assert.deepEqual(loggedOut.map(([url, auth]) => [new URL(url).pathname, auth]), [['/api/auth/logout', 'Bearer a'], ['/api/auth/logout', 'Bearer b']]);
});
