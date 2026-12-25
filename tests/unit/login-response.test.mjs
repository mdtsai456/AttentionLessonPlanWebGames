// 登入回應：429（密碼錯太多次）要顯示後端訊息，不要變成「請聯絡管理者」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

function loginWith(response) {
  const window = { location: { hostname: 'localhost', protocol: 'http:', pathname: '/app/Home/index.html', origin: 'http://localhost:5001' }, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/api.js`, 'utf8'), { window, fetch: async () => response, AbortController });
  return window.WebGameApi;
}

test('429 顯示後端給的等待訊息', async () => {
  const api = loginWith({ status: 429, ok: false, json: async () => ({ detail: '密碼錯誤次數太多，請 15 分鐘後再試' }) });
  await assert.rejects(api.loginStudent('S001', 'x'), { message: '密碼錯誤次數太多，請 15 分鐘後再試' });
  await assert.rejects(api.loginTeacher('T001', 'x'), { message: '密碼錯誤次數太多，請 15 分鐘後再試' });
});

test('429 讀不到 body 時仍顯示預設等待訊息', async () => {
  const api = loginWith({ status: 429, ok: false, json: async () => { throw new SyntaxError('bad'); } });
  await assert.rejects(api.loginStudent('S001', 'x'), { message: '密碼錯誤次數太多，請稍後再試' });
});

test('401 仍回傳 null（帳號或密碼錯誤）', async () => {
  const api = loginWith({ status: 401, ok: false, json: async () => ({}) });
  assert.equal(await api.loginStudent('S001', 'x'), null);
});

test('503（同時登入的人太多）顯示後端訊息，不是「伺服器發生錯誤」', async () => {
  const api = loginWith({ status: 503, ok: false, json: async () => ({ detail: '目前登入的人太多，請稍後再試' }) });
  await assert.rejects(api.loginStudent('S001', 'x'), { message: '目前登入的人太多，請稍後再試' });
  await assert.rejects(api.loginTeacher('T001', 'x'), { message: '目前登入的人太多，請稍後再試' });
});

test('沒有 detail 的 503（例如 Railway 自己回的）仍顯示伺服器錯誤', async () => {
  const api = loginWith({ status: 503, ok: false, json: async () => { throw new SyntaxError('html'); } });
  await assert.rejects(api.loginStudent('S001', 'x'), { message: '登入伺服器發生錯誤（HTTP 503），請稍後再試' });
});

// 雙人登入（issue #138）：兩位一起送一次，後端兩位都通過才接手登入。
function pairLoginWith(response) {
  const window = { location: { hostname: 'localhost', protocol: 'http:', pathname: '/app/Home/index.html', origin: 'http://localhost:5001' }, setTimeout, clearTimeout };
  const requests = [];
  const fetch = async (url, init) => { requests.push({ url, body: JSON.parse(init.body) }); return response; };
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/api.js`, 'utf8'), { window, fetch, AbortController });
  return { api: window.WebGameApi, requests };
}

// api.js 在 vm 裡執行，回傳的物件來自另一個 realm，先轉成一般物件再比對。
const plain = (value) => JSON.parse(JSON.stringify(value));

const PAIR = [{ account: 'S001', password: 'a', currentDay: '3' }, { account: 'S002', password: 'b' }];

test('雙人登入成功：一次送出兩位，回傳兩位的登入結果', async () => {
  const students = [{ token: 't1', studentKey: 'G1_S01' }, { token: 't2', studentKey: 'G1_S02' }];
  const { api, requests } = pairLoginWith({ status: 200, ok: true, json: async () => ({ students }) });

  assert.deepEqual(plain(await api.loginStudentPair(...PAIR)), { students });
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/api\/auth\/student\/pair-login$/);
  // 只送帳號密碼，其他欄位不送。
  assert.deepEqual(requests[0].body, { students: [{ account: 'S001', password: 'a' }, { account: 'S002', password: 'b' }] });
});

test('雙人登入 401：回傳是哪一位帳號或密碼錯', async () => {
  const { api } = pairLoginWith({ status: 401, ok: false, json: async () => ({ detail: '帳號或密碼錯誤', player: 2 }) });
  assert.deepEqual(plain(await api.loginStudentPair(...PAIR)), { wrongPlayer: 2 });
});

test('雙人登入 429／503：顯示後端訊息，錯誤帶著是哪一位', async () => {
  for (const [status, detail, player] of [[429, '密碼錯誤次數太多，請找老師解除鎖定，或 15 分鐘後再試', 1], [503, '目前登入的人太多，請稍後再試', 2]]) {
    const { api } = pairLoginWith({ status, ok: false, json: async () => ({ detail, player }) });
    await assert.rejects(api.loginStudentPair(...PAIR), (err) => err.message === detail && err.player === player);
  }
});

test('雙人登入 400：兩格同一個帳號，顯示後端訊息', async () => {
  const { api } = pairLoginWith({ status: 400, ok: false, json: async () => ({ detail: '兩位學生要使用不同的帳號' }) });
  await assert.rejects(api.loginStudentPair(...PAIR), (err) => err.message === '兩位學生要使用不同的帳號' && err.player === 0);
});

test('雙人登入 2xx 但少一位的 token：當成格式錯誤', async () => {
  const { api } = pairLoginWith({ status: 200, ok: true, json: async () => ({ students: [{ token: 't1' }, {}] }) });
  await assert.rejects(api.loginStudentPair(...PAIR), { message: '登入伺服器回應格式錯誤，請稍後再試' });
});

test('讀登入回應時斷線或逾時：保留原本的錯誤，不說成格式錯誤', async () => {
  for (const name of ['TypeError', 'AbortError']) {
    const api = loginWith({ status: 200, ok: true, json: async () => { throw Object.assign(new Error('連線中斷'), { name }); } });
    await assert.rejects(api.loginStudent('S001', 'x'), { name });
  }
});
