// shared/api.js 的成績開局票（#147）：開局預取、附票、存檔時補拿；頁面載入時預拿幾局的票、背景補拿票會重試（#175）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';
import { webGameTimers } from '../support/timers.mjs';

const API = fs.readFileSync(`${SITE_ROOT}/shared/api.js`, 'utf8');
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FIRST = { grade: 'G1', caseId: 'S01', school: 'A' };
const SECOND = { grade: 'G2', caseId: 'S02', school: 'B' };
const OTHER = { grade: 'G3', caseId: 'S03', school: 'A' };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const offlineError = () => Promise.reject(new TypeError('Failed to fetch'));
const idOf = (call) => JSON.parse(call.body).submissionId;
/** 每一局的第一次拿票卡住不回，之後的照常發票。 */
function firstHangs() {
  const seen = new Set();
  return (_url, opts) => {
    const id = idOf(opts);
    if (seen.has(id)) return issued(opts);
    seen.add(id);
    return new Promise(() => {});
  };
}

/** 拿票的假回應：票寫明用哪個 token、哪一局拿的。 */
function issued(opts) {
  const token = opts.headers.Authorization.replace('Bearer ', '');
  const { submissionId } = JSON.parse(opts.body);
  return { ok: true, status: 200, json: async () => ({ ticket: `T|${token}|${submissionId}` }) };
}

/**
 * gameId：頁面的 window.WEBGAME_GAME_ID，null（選遊戲頁等沒有）就不預拿。
 * fast：頁面的計時器快 100 倍（背景補拿票的重試間隔）；Date.now 照真實時間。
 * 裝置說不說斷線：改 window.navigator.onLine（預設 true）。
 */
function api({
  active = true, mode = 'double', bodies = [FIRST, SECOND], respond = (_url, opts) => issued(opts), gameId = 'EFT', fast = false,
} = {}) {
  const calls = [];
  let invalidated = false;
  const auth = {
    active,
    mode,
    // 真的 players() 在 invalidate 之後是空陣列（登入清掉了）。
    players: () => (invalidated ? [] : bodies.map((body, index) => ({ ...body, token: ['one', 'two'][index] }))),
    // 真的 invalidate 會清掉登入、導回登入頁：之後不再是驗證過的登入，也不是重新驗證中。
    invalidate() { invalidated = true; auth.active = false; },
  };
  const events = new EventTarget();
  const window = {
    location: { hostname: 'localhost', protocol: 'http:', pathname: '/app/EFT/single.html', origin: 'http://localhost:5001' },
    WebGameAuth: auth,
    WEBGAME_GAME_ID: gameId,
    navigator: { onLine: true },
    // 頁面上 require-student.js 給的原生計時器（拿票的等待與重試用它）。
    WebGameTimers: webGameTimers({ setTimeout: fast ? (fn, ms) => setTimeout(fn, ms / 100) : setTimeout }),
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    Event,
  };
  vm.runInNewContext(API, {
    window,
    crypto: globalThis.crypto,
    fetch: (url, opts) => {
      calls.push({ url, ...opts });
      return respond(url, opts, calls.length);
    },
  });
  return { instance: window.WebGameApi, window, calls, auth, invalidated: () => invalidated };
}

function score(student, submissionId, mode = 'double') {
  return { lessonId: '1140908_EFT', data: { ...student, mode, submissionId, stats: [] } };
}

test('newSubmissionId：這一局每位登入學生各有一張票，用各自的 token 和頁面的遊戲', () => {
  const { instance, calls } = api();
  const id = instance.newSubmissionId();
  assert.match(id, V4);
  const mine = calls.filter((call) => idOf(call) === id);
  assert.equal(mine.length, 2);
  for (const call of mine) {
    assert.equal(call.url, '/api/sessions/ticket');
    assert.equal(call.method, 'POST');
    assert.deepEqual(JSON.parse(call.body), { gameId: 'EFT', submissionId: id });
  }
  assert.deepEqual(mine.map((call) => call.headers.Authorization), ['Bearer one', 'Bearer two']);
});

test('雙人拿票帶搭檔的 token（後端把搭檔簽進票裡，pairId 用他算）；單人不帶', () => {
  const double = api();
  const id = double.instance.newSubmissionId();
  const mine = double.calls.filter((call) => idOf(call) === id);
  assert.deepEqual(mine.map((call) => call.headers['X-Partner-Authorization']), ['Bearer two', 'Bearer one']);

  const single = api({ mode: 'single', bodies: [FIRST] });
  single.instance.newSubmissionId();
  assert.ok(single.calls.length > 0);
  for (const call of single.calls) assert.equal('X-Partner-Authorization' in call.headers, false);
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
  let offline = true;
  const { instance, calls } = api({
    mode: 'single', bodies: [FIRST],
    respond: (_url, opts) => (offline ? offlineError() : issued(opts)),
  });
  const id = instance.newSubmissionId();
  await tick();
  offline = false;
  const result = await instance.ensureTicket(score(FIRST, id, 'single'));
  assert.equal(result.ticket, `T|one|${id}`);
  assert.equal(calls.filter((call) => idOf(call) === id).length, 2);
});

test('ensureTicket：等進行中的那一次，不重拿', async () => {
  const held = new Map();
  const { instance, calls } = api({
    mode: 'single', bodies: [FIRST],
    respond: (_url, opts) => new Promise((resolve) => { held.set(idOf(opts), () => resolve(issued(opts))); }),
  });
  const id = instance.newSubmissionId();
  const waiting = instance.ensureTicket(score(FIRST, id, 'single'));
  await tick();
  held.get(id)();
  const result = await waiting;
  assert.equal(result.ticket, `T|one|${id}`);
  assert.equal(calls.filter((call) => idOf(call) === id).length, 1);
});

test('ensureTicket：超過時間拿不到票回傳 null', async () => {
  const { instance } = api({ mode: 'single', bodies: [FIRST], respond: () => new Promise(() => {}) });
  const id = instance.newSubmissionId();
  assert.equal(await instance.ensureTicket(score(FIRST, id, 'single'), { timeoutMs: 20 }), null);
});

test('ensureTicket：上一次等到逾時，再試一次時重新拿票，不再等卡住的那一次', async () => {
  const { instance, calls } = api({ mode: 'single', bodies: [FIRST], respond: firstHangs() });
  const id = instance.newSubmissionId();
  const payload = score(FIRST, id, 'single');
  assert.equal(await instance.ensureTicket(payload, { timeoutMs: 20 }), null);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const retried = await instance.ensureTicket(payload, { timeoutMs: 20 });
  assert.equal(retried.ticket, `T|one|${id}`);
  assert.equal(calls.filter((call) => idOf(call) === id).length, 2);
});

test('拿票回 401 時清除登入', async () => {
  const { instance, invalidated } = api({ mode: 'single', bodies: [FIRST], respond: () => ({ ok: false, status: 401, json: async () => ({}) }) });
  assert.equal(await instance.ensureTicket(score(FIRST, instance.uuid(), 'single')), null);
  assert.equal(invalidated(), true);
});

test('不是目前登入學生的成績不拿票', async () => {
  const { instance, calls } = api();
  const before = calls.length;
  const others = score(OTHER, instance.uuid());
  assert.equal(await instance.ensureTicket(others), others);
  assert.equal(calls.length, before);
});

test('同帳號雙人：兩筆都拿得到票', async () => {
  const { instance } = api({ bodies: [FIRST, FIRST] });
  const id = instance.newSubmissionId();
  const results = await Promise.all([instance.ensureTicket(score(FIRST, id)), instance.ensureTicket(score(FIRST, id))]);
  for (const result of results) assert.match(result.ticket, new RegExp(`^T\\|(one|two)\\|${id}$`));
});

// ---------------------------------------------------------------------------
// #175：頁面載入（登入剛驗證通過，網路一定通）時先預拿幾局的票，裝置說斷線時開的局用得到。
// 網路通時照舊當場拿：票的簽發時間是 ticket_issued_at（#140），要是開局的伺服器時間。
// ---------------------------------------------------------------------------

test('網路通時開的局不取預拿的：當場產生 submissionId、當場拿票（票的簽發時間才是開局時間，#140）', async () => {
  const { instance, calls } = api();
  await tick();
  const pooled = new Set(calls.map(idOf));
  const before = calls.length;
  const id = instance.newSubmissionId();
  assert.equal(pooled.has(id), false, '網路通時不該用頁面載入時預拿的局');
  const after = calls.slice(before).filter((call) => idOf(call) === id);
  assert.deepEqual(after.map((call) => call.headers.Authorization), ['Bearer one', 'Bearer two']);
});

test('頁面載入時預拿兩局的票，每位登入學生各用自己的 token', () => {
  const { calls } = api();
  const ids = [...new Set(calls.map(idOf))];
  assert.equal(ids.length, 2);
  for (const id of ids) {
    const forId = calls.filter((call) => idOf(call) === id);
    assert.deepEqual(forId.map((call) => call.headers.Authorization), ['Bearer one', 'Bearer two']);
    assert.deepEqual(forId.map((call) => JSON.parse(call.body).gameId), ['EFT', 'EFT']);
  }
});

test('沒有 WEBGAME_GAME_ID 的頁面（選遊戲頁、老師平台）不預拿', () => {
  const { calls } = api({ gameId: null });
  assert.equal(calls.length, 0);
});

test('斷線後才開的局（例如再玩一次）用預拿的 submissionId，存檔時直接附得到票', async () => {
  let offline = false;
  const { instance, window } = api({ respond: (_url, opts) => (offline ? offlineError() : issued(opts)) });
  await tick();
  offline = true;
  window.navigator.onLine = false;
  const id = instance.newSubmissionId();
  await tick();
  assert.equal(instance.attachTicket(score(FIRST, id)).ticket, `T|one|${id}`);
  assert.equal(instance.attachTicket(score(SECOND, id)).ticket, `T|two|${id}`);
});

test('預拿的用完、斷線時開的局沒有票；網路回來（online）時補滿', async () => {
  let offline = false;
  const { instance, window } = api({
    mode: 'single', bodies: [FIRST],
    respond: (_url, opts) => (offline ? offlineError() : issued(opts)),
  });
  await tick();
  offline = true;
  window.navigator.onLine = false;
  const used = [instance.newSubmissionId(), instance.newSubmissionId()];
  await tick();
  for (const id of used) assert.equal(instance.attachTicket(score(FIRST, id, 'single')).ticket, `T|one|${id}`);
  const bare = instance.newSubmissionId();
  await tick();
  assert.equal(instance.attachTicket(score(FIRST, bare, 'single')).ticket, undefined);
  offline = false;
  window.navigator.onLine = true;
  window.dispatchEvent(new Event('online'));
  await tick();
  // 之後又斷線時開的局，用得到網路回來時補滿的票。
  offline = true;
  window.navigator.onLine = false;
  const refilled = instance.newSubmissionId();
  assert.equal(instance.attachTicket(score(FIRST, refilled, 'single')).ticket, `T|one|${refilled}`);
});

// ---------------------------------------------------------------------------
// #175：存檔時拿不到票、成績先留底後，背景補拿票（lateTicket）要真的重試：斷線時 fetch 立刻失敗，
// 只試一次就等於沒有補拿。
// ---------------------------------------------------------------------------

test('lateTicket：拿票立刻失敗（斷線）、之後網路回來，重試拿到票', async () => {
  let offline = true;
  const { instance, calls } = api({
    mode: 'single', bodies: [FIRST], gameId: null, fast: true,
    respond: (_url, opts) => (offline ? offlineError() : issued(opts)),
  });
  const id = instance.uuid();
  const waiting = instance.lateTicket(score(FIRST, id, 'single'));
  await sleep(5);
  assert.equal(calls.length >= 1, true);
  offline = false;
  const result = await waiting;
  assert.equal(result.ticket, `T|one|${id}`);
  assert.equal(calls.length >= 2, true);
  // 拿到之後存檔（attachTicket）也附得到。
  assert.equal(instance.attachTicket(score(FIRST, id, 'single')).ticket, `T|one|${id}`);
});

test('lateTicket：online 事件時馬上再試，不等下一次重試', async () => {
  let offline = true;
  const { instance, window } = api({
    mode: 'single', bodies: [FIRST], gameId: null,
    respond: (_url, opts) => (offline ? offlineError() : issued(opts)),
  });
  const id = instance.uuid();
  const waiting = instance.lateTicket(score(FIRST, id, 'single'));
  await tick();
  offline = false;
  window.dispatchEvent(new Event('online'));
  const result = await Promise.race([waiting, sleep(300).then(() => 'still waiting')]);
  assert.equal(result.ticket, `T|one|${id}`);
});

test('lateTicket：超過時限仍拿不到就回 null，之後不再拿', async () => {
  const { instance, calls } = api({ mode: 'single', bodies: [FIRST], gameId: null, fast: true, respond: offlineError });
  const result = await instance.lateTicket(score(FIRST, instance.uuid(), 'single'), { timeoutMs: 100 });
  assert.equal(result, null);
  const attempts = calls.length;
  assert.equal(attempts >= 2, true);
  await sleep(50);
  assert.equal(calls.length, attempts);
});

test('lateTicket：拿票回 401（登入失效）就停，不等到時限', async () => {
  const { instance, calls, invalidated } = api({
    mode: 'single', bodies: [FIRST], gameId: null, fast: true,
    respond: () => ({ ok: false, status: 401, json: async () => ({}) }),
  });
  const result = await Promise.race([instance.lateTicket(score(FIRST, instance.uuid(), 'single')), sleep(500).then(() => 'still waiting')]);
  assert.equal(result, null);
  assert.equal(invalidated(), true);
  assert.equal(calls.length, 1);
});

test('lateTicket：每次試之前呼叫 beforeTry（留底的送出中標記重新計時，等票的最後幾秒也不會過期）', async () => {
  let offline = true;
  const { instance, calls } = api({
    mode: 'single', bodies: [FIRST], gameId: null, fast: true,
    respond: (_url, opts) => (offline ? offlineError() : issued(opts)),
  });
  const id = instance.uuid();
  let tries = 0;
  const waiting = instance.lateTicket(score(FIRST, id, 'single'), { beforeTry: () => { tries += 1; } });
  await sleep(40);
  offline = false;
  const result = await waiting;
  assert.equal(result.ticket, `T|one|${id}`);
  assert.equal(tries >= 2, true);
  assert.equal(tries, calls.filter((call) => idOf(call) === id).length);
});
