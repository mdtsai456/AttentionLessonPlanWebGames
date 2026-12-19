// shared/api.js 的成績開局票（#147）：開局預取、附票、存檔時補拿。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../site.mjs';

const API_BASE = fs.readFileSync(`${SITE_ROOT}/shared/api-base.js`, 'utf8');
const API = fs.readFileSync(`${SITE_ROOT}/shared/api.js`, 'utf8');
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FIRST = { grade: 'G1', caseId: 'S01', school: 'A' };
const SECOND = { grade: 'G2', caseId: 'S02', school: 'B' };
const OTHER = { grade: 'G3', caseId: 'S03', school: 'A' };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** 拿票的假回應：票寫明用哪個 token、哪一局拿的。 */
function issued(opts) {
  const token = opts.headers.Authorization.replace('Bearer ', '');
  const { submissionId } = JSON.parse(opts.body);
  return { ok: true, status: 200, json: async () => ({ ticket: `T|${token}|${submissionId}` }) };
}

function api({ active = true, mode = 'double', bodies = [FIRST, SECOND], respond = (_url, opts) => issued(opts) } = {}) {
  const calls = [];
  let invalidated = false;
  const auth = {
    active,
    session: { mode, bodies: bodies.map((body) => ({ role: 'student', ...body })), tokens: ['one', 'two'] },
    invalidate() { invalidated = true; },
  };
  const window = {
    location: { hostname: 'localhost', protocol: 'http:', pathname: '/app/EFT_single/EFT_single.html', origin: 'http://localhost:5001' },
    WebGameAuth: auth,
    WEBGAME_GAME_ID: 'EFT',
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(API_BASE, { window });
  vm.runInNewContext(API, {
    window,
    crypto: globalThis.crypto,
    fetch: (url, opts) => {
      calls.push({ url, ...opts });
      return respond(url, opts, calls.length);
    },
  });
  return { instance: window.WebGameApi, calls, auth, invalidated: () => invalidated };
}

function score(student, submissionId, mode = 'double') {
  return { lessonId: '1140908_EFT', data: { ...student, mode, submissionId, stats: [] } };
}

test('newSubmissionId：替每位登入學生各拿一張票，用各自的 token 和頁面的遊戲', () => {
  const { instance, calls } = api();
  const id = instance.newSubmissionId();
  assert.match(id, V4);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.url, 'http://localhost:5001/api/sessions/ticket');
    assert.equal(call.method, 'POST');
    assert.deepEqual(JSON.parse(call.body), { gameId: 'EFT', submissionId: id });
  }
  assert.deepEqual(calls.map((call) => call.headers.Authorization), ['Bearer one', 'Bearer two']);
});

test('newSubmissionId(student) 只替那位拿票', () => {
  const { instance, calls } = api();
  instance.newSubmissionId(SECOND);
  assert.deepEqual(calls.map((call) => call.headers.Authorization), ['Bearer two']);
});

test('登入還沒驗證完時不預取，存檔時 ensureTicket 補拿', async () => {
  const { instance, calls, auth } = api({ active: false });
  const id = instance.newSubmissionId();
  assert.equal(calls.length, 0);
  auth.active = true;
  const result = await instance.ensureTicket(score(FIRST, id));
  assert.equal(result.ticket, `T|one|${id}`);
  assert.equal(calls.length, 1);
});

test('attachTicket：拿到後附在 ticket，不改原 payload；別的學生、別局不附', async () => {
  const { instance } = api();
  const id = instance.newSubmissionId();
  await tick();
  const mine = score(FIRST, id);
  const attached = instance.attachTicket(mine);
  assert.equal(attached.ticket, `T|one|${id}`);
  assert.deepEqual(attached.data, mine.data);
  assert.equal('ticket' in mine, false);
  assert.equal(instance.attachTicket(score(SECOND, id)).ticket, `T|two|${id}`);
  const others = score(OTHER, id);
  assert.equal(instance.attachTicket(others), others);
  const otherPlay = score(FIRST, 'another-play');
  assert.equal(instance.attachTicket(otherPlay), otherPlay);
});

test('ensureTicket：預取失敗時再拿一次', async () => {
  const { instance, calls } = api({
    mode: 'single', bodies: [FIRST],
    respond: (_url, opts, count) => (count === 1 ? Promise.reject(new TypeError('Failed to fetch')) : issued(opts)),
  });
  const id = instance.newSubmissionId();
  await tick();
  const result = await instance.ensureTicket(score(FIRST, id, 'single'));
  assert.equal(result.ticket, `T|one|${id}`);
  assert.equal(calls.length, 2);
});

test('ensureTicket：等進行中的那一次，不重拿', async () => {
  let release;
  const { instance, calls } = api({
    mode: 'single', bodies: [FIRST],
    respond: (_url, opts) => new Promise((resolve) => { release = () => resolve(issued(opts)); }),
  });
  const id = instance.newSubmissionId();
  const waiting = instance.ensureTicket(score(FIRST, id, 'single'));
  await tick();
  release();
  const result = await waiting;
  assert.equal(result.ticket, `T|one|${id}`);
  assert.equal(calls.length, 1);
});

test('ensureTicket：超過時間拿不到票回傳 null', async () => {
  const { instance } = api({ mode: 'single', bodies: [FIRST], respond: () => new Promise(() => {}) });
  const id = instance.newSubmissionId();
  assert.equal(await instance.ensureTicket(score(FIRST, id, 'single'), { timeoutMs: 20 }), null);
});

test('ensureTicket：上一次等到逾時，再試一次時重新拿票，不再等卡住的那一次', async () => {
  const { instance, calls } = api({
    mode: 'single', bodies: [FIRST],
    respond: (_url, opts, count) => (count === 1 ? new Promise(() => {}) : issued(opts)),
  });
  const id = instance.newSubmissionId();
  const payload = score(FIRST, id, 'single');
  assert.equal(await instance.ensureTicket(payload, { timeoutMs: 20 }), null);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const retried = await instance.ensureTicket(payload, { timeoutMs: 20 });
  assert.equal(retried.ticket, `T|one|${id}`);
  assert.equal(calls.length, 2);
});

test('拿票回 401 時清除登入', async () => {
  const { instance, invalidated } = api({ mode: 'single', bodies: [FIRST], respond: () => ({ ok: false, status: 401, json: async () => ({}) }) });
  assert.equal(await instance.ensureTicket(score(FIRST, instance.uuid(), 'single')), null);
  assert.equal(invalidated(), true);
});

test('不是目前登入學生的成績不拿票', async () => {
  const { instance, calls } = api();
  const others = score(OTHER, instance.uuid());
  assert.equal(await instance.ensureTicket(others), others);
  assert.equal(calls.length, 0);
});

test('同帳號雙人：兩筆都拿得到票', async () => {
  const { instance } = api({ bodies: [FIRST, FIRST] });
  const id = instance.newSubmissionId();
  const results = await Promise.all([instance.ensureTicket(score(FIRST, id)), instance.ensureTicket(score(FIRST, id))]);
  for (const result of results) assert.match(result.ticket, new RegExp(`^T\\|(one|two)\\|${id}$`));
});
