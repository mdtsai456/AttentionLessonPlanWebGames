// 登入回應：429（密碼錯太多次）要顯示後端訊息，不要變成「請聯絡管理者」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../site.mjs';

function loginWith(response) {
  const window = { location: { hostname: 'localhost', protocol: 'http:', pathname: '/app/Home/index.html', origin: 'http://localhost:5001' } };
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/api-base.js`, 'utf8'), { window });
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/api.js`, 'utf8'), { window, fetch: async () => response });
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
