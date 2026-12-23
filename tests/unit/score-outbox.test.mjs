// shared/score-outbox.js：送不出去的成績留在 localStorage，之後補送（#125 第 3 項）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

const SOURCE = fs.readFileSync(`${SITE_ROOT}/shared/score-outbox.js`, 'utf8');
const API_BASE_SOURCE = fs.readFileSync(`${SITE_ROOT}/shared/api-base.js`, 'utf8');
const API_SOURCE = fs.readFileSync(`${SITE_ROOT}/shared/api.js`, 'utf8');
const ME = { grade: 'G1', caseId: 'S01', school: 'A' };
const PARTNER = { grade: 'G2', caseId: 'S02', school: 'B' };
const OTHER = { grade: 'G3', caseId: 'S03', school: 'A' };

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    dump: () => Object.fromEntries(map),
  };
}

function score(student, stage, extra = {}) {
  return {
    lessonId: '1140908_EFT',
    data: { ...student, mode: 'single', submissionId: 'play-1', stats: [{ apiname: 'EFT_stage', value: stage }], ...extra },
  };
}

/** respond(payload, opts) 回傳 HTTP 狀態碼，或丟出錯誤（連不上）。storage 給了就共用（同一台電腦的另一個分頁）。 */
function outbox({ stored = {}, storage = fakeStorage(stored), bodies = [ME], mode = 'single', respond = () => 201, extra = {}, api = {} } = {}) {
  const calls = [];
  const same = (a, b) => a.grade === b.grade && a.caseId === b.caseId && a.school === b.school;
  const window = {
    localStorage: storage,
    WebGameAuth: { active: true, mode, players: () => bodies.map((body, i) => ({ ...body, token: `token-${i}` })), invalidate() {} },
    // require-student.js 給的原生計時器（讀退回原因限時用）。
    WebGameTimers: { setTimeout, clearTimeout },
    WebGameApi: {
      SAVE_TIMEOUT_MS: 10000,
      sessionPlayer(payload) {
        const data = payload && payload.data;
        if (!data) return -1;
        if (data.mode === 'double' && mode !== 'double') return -1;
        return bodies.findIndex((body) => same(body, data));
      },
      async submitSession(payload, opts) {
        calls.push({ payload, opts });
        const status = await respond(payload, opts);
        return { status, ok: status >= 200 && status < 300 };
      },
      // 預設：這一局沒有票，也不能替它拿（真的 ensureTicket 遇到這種成績回傳原物件），照樣送出。
      // 票的情境用 ticketApi() 換掉這三個。
      attachTicket: (payload) => payload,
      ensureTicket: (payload) => Promise.resolve(payload),
      lateTicket: () => Promise.resolve(null),
      ...api,
    },
    ...extra,
  };
  vm.runInNewContext(SOURCE, { window, console: { error() {}, warn() {} } });
  const pending = () => Object.entries(storage.dump()).filter(([key]) => key.startsWith('webgame_pending_')).map(([, value]) => JSON.parse(value));
  const rejected = () => Object.entries(storage.dump()).filter(([key]) => key.startsWith('webgame_rejected_')).map(([, value]) => JSON.parse(value));
  return { instance: window.WebGameOutbox, storage, calls, pending, rejected };
}

test('連不上後端：成績留在 localStorage，回 false，暫存沒有 token', async () => {
  const { instance, pending, storage } = outbox({ respond: () => { throw new TypeError('Failed to fetch'); } });
  assert.equal(await instance.submit(score(ME, 3), { timeoutMs: 10 }), false);
  assert.deepEqual(pending(), [score(ME, 3)]);
  assert.equal(JSON.stringify(storage.dump()).includes('token'), false);
  assert.equal(instance.keptLocally(), true);
});

test('後端回 500：回 false，成績留著；重送成功後刪掉', async () => {
  let status = 500;
  const { instance, pending, calls } = outbox({ respond: () => status });
  assert.equal(await instance.submit(score(ME, 3), { player: 1 }), false);
  assert.equal(calls[0].opts.player, 1);
  assert.equal(pending().length, 1);
  status = 201;
  assert.equal(await instance.submit(score(ME, 3)), true);
  assert.deepEqual(pending(), []);
});

test('同一局只留一筆：較高關卡取代較低的，較低的不會蓋掉較高的', async () => {
  const { instance, pending } = outbox({ respond: () => 500 });
  await instance.submit(score(ME, 3));
  await instance.submit(score(ME, 3));
  assert.equal(pending().length, 1);
  await instance.submit(score(ME, 6));
  assert.deepEqual(pending(), [score(ME, 6)]);
  await instance.submit(score(ME, 3));
  assert.deepEqual(pending(), [score(ME, 6)]);
});

test('第 3 關留著、第 6 關送成功：同一局的暫存一起刪掉', async () => {
  let status = 500;
  const { instance, pending } = outbox({ respond: () => status });
  await instance.submit(score(ME, 3));
  status = 201;
  await instance.submit(score(ME, 6));
  assert.deepEqual(pending(), []);
});

test('雙人兩位共用 submissionId，各留各的', async () => {
  const { instance, pending } = outbox({ bodies: [ME, PARTNER], mode: 'double', respond: () => 500 });
  await instance.submit(score(ME, 3, { mode: 'double' }), { player: 1 });
  await instance.submit(score(PARTNER, 3, { mode: 'double' }), { player: 2 });
  assert.equal(pending().length, 2);
});

test('補送：只送目前登入學生的，沿用原本的 submissionId，成功後刪掉', async () => {
  const { instance, calls, pending } = outbox({
    stored: {
      webgame_pending_1: JSON.stringify(score(OTHER, 3, { submissionId: 'other' })),
      webgame_pending_2: JSON.stringify(score(ME, 6, { submissionId: 'mine' })),
    },
    // 模組載入時就會自動補送一次；flush() 與它共用同一次。
  });
  const result = await instance.flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.data.submissionId, 'mine');
  assert.equal(calls[0].opts.timeoutMs, 10000);
  assert.deepEqual(pending(), [score(OTHER, 3, { submissionId: 'other' })]);
  assert.equal(result.sent, 1);
});

test('補送：單人登入不送雙人成績，留到下次雙人登入', async () => {
  const stored = { webgame_pending_1: JSON.stringify(score(ME, 3, { mode: 'double' })) };
  const single = outbox({ stored });
  await single.instance.flush();
  assert.equal(single.calls.length, 0);
  assert.equal(single.pending().length, 1);

  const double = outbox({ stored, bodies: [OTHER, ME], mode: 'double' });
  await double.instance.flush();
  assert.equal(double.calls.length, 1);
  assert.deepEqual(double.pending(), []);
});

test('補送：被後端永久拒絕的移到 rejected，不擋住後面的成績', async () => {
  const bad = score(ME, 3, { submissionId: 'bad' });
  const good = score(ME, 6, { submissionId: 'good' });
  for (const status of [400, 409, 422]) {
    const { instance, pending, rejected } = outbox({
      stored: { webgame_pending_1: JSON.stringify(bad), webgame_pending_2: JSON.stringify(good) },
      respond: (payload) => (payload.data.submissionId === 'bad' ? status : 201),
    });
    const result = await instance.flush();
    assert.deepEqual(pending(), [], `HTTP ${status}`);
    assert.deepEqual(rejected().map(({ rejection, ...entry }) => entry), [bad], `HTTP ${status}`);
    // #139：記下退回的狀態碼與時間，選遊戲頁的下載檔與回報老師平台用。
    assert.equal(rejected()[0].rejection.status, status);
    assert.equal(typeof rejected()[0].rejection.at, 'number');
    assert.equal(result.rejected, 1);
    assert.equal(result.sent, 1);
  }
});

// #187 錯誤 2：存檔當場被後端永久拒絕的成績，要當場移到 rejected，不能留在待送等下次補送再送一次
// （這段期間選遊戲頁還會把它列成待送）。
test('submit：當場被後端永久拒絕就移到 rejected（記下原因），不留在待送', async () => {
  for (const status of [400, 409, 422]) {
    const { instance, pending, rejected } = outbox({
      api: { submitSession: async () => response(status, { detail: '數值超出範圍' }) },
    });
    await instance.submit(score(ME, 3));
    assert.deepEqual(pending(), [], `HTTP ${status}`);
    assert.equal(instance.listAllPending().length, 0, `HTTP ${status}`);
    assert.deepEqual(rejected().map(({ rejection, ...entry }) => entry), [score(ME, 3)], `HTTP ${status}`);
    assert.equal(rejected()[0].rejection.status, status);
    assert.equal(rejected()[0].rejection.reason, '數值超出範圍');
    assert.equal(instance.rejectedByServer(), true);
  }
});

test('被退回的也是同一局只留一筆：再試一次又被拒不多一筆，較高關卡取代較低的', async () => {
  const { instance, rejected } = outbox({ respond: () => 422 });
  await instance.submit(score(ME, 3));
  await instance.submit(score(ME, 3));
  assert.equal(rejected().length, 1);
  await instance.submit(score(ME, 6));
  assert.deepEqual(rejected().map(({ rejection, ...entry }) => entry), [score(ME, 6)]);
  await instance.submit(score(ME, 3, { submissionId: 'play-2' }));
  assert.equal(rejected().length, 2);
});

test('補送：暫時失敗（5xx、401、403、408、429、連不上）留在待送，這次不再往下送', async () => {
  const stored = {
    webgame_pending_1: JSON.stringify(score(ME, 3, { submissionId: 'a' })),
    webgame_pending_2: JSON.stringify(score(ME, 3, { submissionId: 'b' })),
  };
  for (const status of [500, 502, 401, 403, 408, 429, 'network']) {
    const { instance, pending, rejected, calls } = outbox({
      stored,
      respond: () => { if (status === 'network') throw new TypeError('Failed to fetch'); return status; },
    });
    const result = await instance.flush();
    assert.equal(pending().length, 2, `HTTP ${status}`);
    assert.deepEqual(rejected(), []);
    assert.equal(result.failed, 1);
    assert.ok(calls.length >= 1);
  }
});

test('補送：同時呼叫共用一次，不會重複送', async () => {
  const { instance, calls } = outbox({ stored: { webgame_pending_1: JSON.stringify(score(ME, 3)) } });
  await Promise.all([instance.flush(), instance.flush()]);
  assert.equal(calls.length, 1);
});

test('壞掉的暫存資料直接清掉，不擋住補送', async () => {
  const { instance, calls, storage } = outbox({
    stored: { webgame_pending_1: '{壞掉', webgame_pending_2: JSON.stringify(score(ME, 3)) },
  });
  await instance.flush();
  assert.equal(calls.length, 1);
  assert.equal(storage.getItem('webgame_pending_1'), null);
});

test('localStorage 不能用時，送成績的結果不受影響', async () => {
  const { instance, storage } = outbox({ respond: () => 500 });
  storage.setItem = () => { throw new Error('QuotaExceededError'); };
  assert.equal(await instance.submit(score(ME, 3)), false);
  assert.equal(instance.keptLocally(), false);
});

// #187 錯誤 3：離開提示的「成績已經先留在這台電腦」看的是這一次沒存好的成績，不是這位學生的任何一筆待送。
test('keptLocally：看這一次沒存好的成績有沒有留底，不看這位學生別的待送', async () => {
  const older = score(ME, 6, { submissionId: 'older' });
  const { instance, storage } = outbox({ stored: { webgame_pending_1: JSON.stringify(older) }, respond: () => 500 });
  await instance.flush();
  instance.resetFailures();
  assert.equal(instance.keptLocally(), false, '沒有沒存好的成績');
  const setItem = storage.setItem;
  storage.setItem = () => { throw new Error('QuotaExceededError'); };
  await instance.submit(score(ME, 3));
  assert.equal(instance.keptLocally(), false, '這一次的沒能留底');
  storage.setItem = setItem;
  instance.resetFailures();
  await instance.submit(score(ME, 3));
  assert.equal(instance.keptLocally(), true);
});

// #125 第 1 項：畫面要分得出「後端明確拒絕」和「網路問題」。
test('rejectedByServer：422、409 算被拒絕；500、401、連不上不算；resetFailures 之後重新算', async () => {
  for (const [status, expected] of [[422, true], [409, true], [500, false], [401, false], [429, false], ['network', false]]) {
    const { instance } = outbox({ respond: () => { if (status === 'network') throw new TypeError('Failed to fetch'); return status; } });
    assert.equal(instance.rejectedByServer(), false);
    await instance.submit(score(ME, 3)).catch(() => {});
    assert.equal(instance.rejectedByServer(), expected, `HTTP ${status}`);
    instance.resetFailures();
    assert.equal(instance.rejectedByServer(), false);
  }
});

test('rejectedByServer：雙人一位被拒、一位存好，仍算被拒絕', async () => {
  const { instance } = outbox({ bodies: [ME, PARTNER], mode: 'double', respond: (payload) => (payload.data.caseId === ME.caseId ? 422 : 201) });
  await instance.submit(score(ME, 6, { mode: 'double' }));
  await instance.submit(score(PARTNER, 6, { mode: 'double' }));
  assert.equal(instance.rejectedByServer(), true);
});

// #125 第 2 項：選遊戲頁要列出這台電腦上所有被退回的成績。
test('listAllRejected：五款遊戲的被拒成績都列出，不分學生；待送的不列', async () => {
  const dccs = { lessonId: 'lesson_DCCS', data: { ...OTHER, mode: 'single', submissionId: 'dccs-1', stats: [] } };
  const { instance } = outbox({
    stored: {
      webgame_rejected_1: JSON.stringify(score(ME, 3)),
      webgame_pending_2: JSON.stringify(score(ME, 6, { submissionId: 'still-pending' })),
      webgame_rejected_3: JSON.stringify(dccs),
    },
    respond: () => 500,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(instance.listAllRejected())), [
    { key: 'webgame_rejected_1', payload: score(ME, 3) },
    { key: 'webgame_rejected_3', payload: dccs },
  ]);
});

// #145：送出前就先留底。請求還在路上時關掉分頁、或雙人另一位的 401 讓頁面導走，成績也已經在這台電腦。
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('submit：送出前就先留底，請求還在路上時已經在 localStorage；送成功才刪掉', async () => {
  const reply = deferred();
  const { instance, pending } = outbox({ respond: () => reply.promise });
  const saving = instance.submit(score(ME, 6));
  assert.deepEqual(pending(), [score(ME, 6)]);
  reply.resolve(201);
  await saving;
  assert.deepEqual(pending(), []);
});

test('submit：送出途中暫存被清掉，送失敗時再留一次', async () => {
  const reply = deferred();
  const { instance, pending, storage } = outbox({ respond: () => reply.promise });
  const saving = instance.submit(score(ME, 6));
  for (const [key] of Object.entries(storage.dump())) storage.removeItem(key);
  reply.resolve(500);
  await saving;
  assert.deepEqual(pending(), [score(ME, 6)]);
});

test('補送：不會再送一次同一頁正在 submit 的成績', async () => {
  const reply = deferred();
  const { instance, calls, pending } = outbox({ respond: () => reply.promise });
  await instance.flush();
  const saving = instance.submit(score(ME, 6));
  const result = await instance.flush();
  assert.equal(calls.length, 1);
  assert.equal(result.attempted, 0);
  reply.resolve(201);
  await saving;
  assert.deepEqual(pending(), []);
});

test('補送：別的分頁正在送（webgame_sending_ 標記一分鐘內）就跳過，標記過期才送', async () => {
  const key = 'webgame_pending_1';
  const fresh = outbox({ stored: { [key]: JSON.stringify(score(ME, 6)), [`webgame_sending_${key}`]: String(Date.now()) } });
  const skipped = await fresh.instance.flush();
  assert.equal(fresh.calls.length, 0);
  assert.equal(skipped.attempted, 0);
  assert.equal(fresh.pending().length, 1);

  const stale = outbox({ stored: { [key]: JSON.stringify(score(ME, 6)), [`webgame_sending_${key}`]: String(Date.now() - 120_000) } });
  await stale.instance.flush();
  assert.equal(stale.calls.length, 1);
  assert.deepEqual(stale.pending(), []);
  assert.equal(stale.storage.getItem(`webgame_sending_${key}`), null);
});

test('submit：送出期間留 webgame_sending_ 標記讓別的分頁跳過，送完就拿掉', async () => {
  const reply = deferred();
  const { instance, storage } = outbox({ respond: () => reply.promise });
  const saving = instance.submit(score(ME, 6));
  const markers = () => Object.keys(storage.dump()).filter((key) => key.startsWith('webgame_sending_'));
  assert.equal(markers().length, 1);
  assert.ok(storage.getItem(markers()[0].replace('webgame_sending_', '')), '標記指向那筆暫存');
  reply.resolve(500);
  await saving;
  assert.deepEqual(markers(), []);
});

test('頁面關掉（pagehide）時拿掉這一頁的送出標記：請求會被中斷，下一頁要能馬上補送', async () => {
  const listeners = {};
  const reply = deferred();
  const { instance, storage } = outbox({
    respond: () => reply.promise,
    extra: { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); } },
  });
  void instance.submit(score(ME, 6));
  assert.ok(Object.keys(storage.dump()).some((key) => key.startsWith('webgame_sending_')));
  listeners.pagehide.forEach((fn) => fn({ persisted: false }));
  assert.equal(Object.keys(storage.dump()).some((key) => key.startsWith('webgame_sending_')), false);
  assert.equal(Object.keys(storage.dump()).filter((key) => key.startsWith('webgame_pending_')).length, 1);
});

test('補送：送出途中同一局被換成較高關卡，送完不會把較高的那筆刪掉', async () => {
  const replies = [];
  const { instance, pending } = outbox({
    stored: { webgame_pending_1: JSON.stringify(score(ME, 3)) },
    respond: () => { const reply = deferred(); replies.push(reply); return reply.promise; },
  });
  // 載入時的自動補送正在送第 3 關。
  assert.equal(replies.length, 1);
  const saving = instance.submit(score(ME, 6));
  assert.deepEqual(pending(), [score(ME, 6)]);
  // 先等過 ensureTicket（沒有票時照樣送），第 6 關的請求才送出。
  await new Promise((resolve) => setImmediate(resolve));
  replies[1].resolve(500);
  await saving;
  replies[0].resolve(201);
  await instance.flush();
  assert.deepEqual(pending(), [score(ME, 6)]);
});

test('submit：送出期間交給 trackSave，離開提醒才知道成績還在送', async () => {
  const tracked = [];
  const reply = deferred();
  const { instance } = outbox({ respond: () => reply.promise, extra: { trackSave: (promise) => { tracked.push(promise); return promise; } } });
  const saving = instance.submit(score(ME, 6));
  assert.equal(tracked.length, 1);
  let settled = false;
  tracked[0].then(() => { settled = true; }, () => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);
  reply.resolve(201);
  await saving;
  await Promise.resolve();
  assert.equal(settled, true);
});

// #146：選遊戲頁要列出這台電腦上所有學生、所有模式的待送成績，正在送的不列。
test('listAllPending：五款遊戲的待送成績都列出，不分學生與模式；正在送的不列、過期標記照列', async () => {
  const dccs = { lessonId: 'lesson_DCCS', data: { ...OTHER, mode: 'double', submissionId: 'dccs-1', stats: [] } };
  const mine = score(ME, 3, { submissionId: 'mine' });
  const theirs = score(OTHER, 6, { submissionId: 'theirs', mode: 'double' });
  const sending = score(PARTNER, 6, { submissionId: 'sending' });
  const { instance, storage } = outbox({
    stored: {
      webgame_pending_1: JSON.stringify(mine),
      webgame_pending_2: JSON.stringify(theirs),
      webgame_pending_3: JSON.stringify(sending),
      webgame_sending_webgame_pending_3: String(Date.now()),
      webgame_pending_4: JSON.stringify(dccs),
      webgame_sending_webgame_pending_4: String(Date.now() - 120_000),
      webgame_rejected_6: JSON.stringify(score(ME, 3, { submissionId: 'rejected' })),
    },
    // 載入時的補送失敗：自己的那筆還在待送。
    respond: () => 500,
  });
  await instance.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(instance.listAllPending())), [
    { key: 'webgame_pending_1', payload: mine },
    { key: 'webgame_pending_2', payload: theirs },
    { key: 'webgame_pending_4', payload: dccs },
  ]);
  assert.equal(storage.getItem('webgame_sending_webgame_pending_4'), null, '過期的標記順手刪掉');
});

test('補送期間也留送出標記：別的分頁不會同時送、選遊戲頁不會列出；送完拿掉', async () => {
  const reply = deferred();
  const { instance, storage } = outbox({
    stored: { webgame_pending_1: JSON.stringify(score(ME, 3)) },
    respond: () => reply.promise,
  });
  // 模組載入時的自動補送正在送這一筆。
  assert.ok(storage.getItem('webgame_sending_webgame_pending_1'));
  assert.equal(instance.listAllPending().length, 0);
  reply.resolve(500);
  await instance.flush();
  assert.equal(storage.getItem('webgame_sending_webgame_pending_1'), null);
  assert.equal(instance.listAllPending().length, 1);
});

// #147：成績開局票。存檔路徑附票（留底與送出都帶），補送只送暫存裡原本的票。
// ensured 沒給：拿不到票（ensureTicket 回傳 null）。options 記下每次 ensureTicket 的第二個參數。
// late 沒給：背景補拿票（lateTicket）也拿不到。lateOptions 記下每次 lateTicket 的第二個參數。
function ticketApi({ attached = null, ensured = null, late = null } = {}) {
  const counts = { attach: 0, ensure: 0, late: 0 };
  const options = [];
  const lateOptions = [];
  return {
    counts,
    options,
    lateOptions,
    api: {
      attachTicket(payload) { counts.attach += 1; return attached ? { ...payload, ticket: attached } : payload; },
      ensureTicket(payload, opts) {
        counts.ensure += 1;
        options.push(opts);
        return ensured ? ensured(payload) : Promise.resolve(null);
      },
      lateTicket(payload, opts) {
        counts.late += 1;
        lateOptions.push(opts);
        return late ? late(payload) : Promise.resolve(null);
      },
    },
  };
}

test('有票時：留底的那筆和送出的本文都帶票', async () => {
  const tickets = ticketApi({ attached: 'T' });
  const { instance, pending, calls } = outbox({ respond: () => 500, api: tickets.api });
  await instance.submit(score(ME, 3));
  assert.equal(pending()[0].ticket, 'T');
  assert.equal(calls[0].payload.ticket, 'T');
  assert.equal(tickets.counts.ensure, 0);
});

test('沒預取到票：留底當下已標記送出中，拿到票後更新留底再送', async () => {
  const waiting = deferred();
  const tracked = [];
  const tickets = ticketApi({ ensured: () => waiting.promise });
  const { instance, pending, calls, storage } = outbox({
    respond: () => 500, api: tickets.api, extra: { trackSave: (promise) => { tracked.push(promise); return promise; } },
  });
  const saving = instance.submit(score(ME, 3));
  await Promise.resolve();
  const keys = Object.keys(storage.dump());
  assert.equal(keys.some((key) => key.startsWith('webgame_sending_webgame_pending_')), true);
  assert.equal('ticket' in pending()[0], false);
  assert.equal(calls.length, 0);
  assert.equal(tracked.length, 1);
  let settled = false;
  tracked[0].then(() => { settled = true; }, () => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);
  waiting.resolve({ ...score(ME, 3), ticket: 'LATE' });
  await saving;
  assert.equal(calls[0].payload.ticket, 'LATE');
  assert.equal(pending().length, 1);
  assert.equal(pending()[0].ticket, 'LATE');
});

test('拿不到票時不送（送了也只會被拒收）：留在這台電腦、算連不上，再試一次會再拿票', async () => {
  const tickets = ticketApi();
  const { instance, calls, pending } = outbox({ api: tickets.api });
  instance.resetFailures();
  assert.equal(await instance.submit(score(ME, 3)), false);
  assert.equal(calls.length, 0);
  assert.equal(pending().length, 1);
  assert.equal(instance.keptLocally(), true);
  assert.equal(instance.rejectedByServer(), false);
});

test('票晚到：補進留底，離開這一頁後的補送帶得到票', async () => {
  const late = deferred();
  const tickets = ticketApi({ late: (payload) => late.promise.then(() => ({ ...payload, ticket: 'LATE' })) });
  const { instance, calls, pending } = outbox({ api: tickets.api });
  assert.equal(await instance.submit(score(ME, 3)), false);
  assert.equal('ticket' in pending()[0], false);
  assert.equal(tickets.counts.late, 1);
  late.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(pending().length, 1);
  assert.equal(pending()[0].ticket, 'LATE');
  assert.equal(calls.length, 0);
});

test('背景等票期間，每次重試前把送出中標記重新計時（等票的最後幾秒別的分頁也不會當成過期），不多算一筆', async () => {
  const late = deferred();
  const tickets = ticketApi({ late: () => late.promise.then(() => null) });
  const { instance, storage } = outbox({ api: tickets.api });
  assert.equal(await instance.submit(score(ME, 3)), false);
  const marks = () => Object.keys(storage.dump()).filter((key) => key.startsWith('webgame_sending_'));
  const [mark] = marks();
  assert.ok(mark);
  // 已經等了快一分鐘（SENDING_TTL_MS）：別的分頁再過一下就會當成過期。
  storage.setItem(mark, String(Date.now() - 59_000));
  const { beforeTry } = tickets.lateOptions[0] || {};
  assert.equal(typeof beforeTry, 'function', 'lateTicket 要拿到 beforeTry');
  beforeTry();
  assert.ok(Date.now() - Number(storage.getItem(mark)) < 1000, '重試前要重新計時');
  // 重新計時不算多送一筆：補拿結束就拿掉標記。
  late.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(marks(), []);
});

test('拿不到票時記下來（missingTicket）：離開詢問不能說之後補送得進去', async () => {
  const tickets = ticketApi();
  let status = 201;
  const { instance } = outbox({ api: tickets.api, respond: () => status });
  instance.resetFailures();
  assert.equal(instance.missingTicket(), false);
  assert.equal(await instance.submit(score(ME, 3)), false);
  assert.equal(instance.missingTicket(), true);
  assert.equal(instance.rejectedByServer(), false);
  instance.resetFailures();
  assert.equal(instance.missingTicket(), false);
  // 有票、只是送不出去（500）：之後補送得進去，不算。
  const withTicket = outbox({ api: ticketApi({ attached: 'T' }).api, respond: () => 500 });
  withTicket.instance.resetFailures();
  await withTicket.instance.submit(score(ME, 3));
  assert.equal(withTicket.instance.missingTicket(), false);
  status = 201;
});

// #175：用真的 shared/api.js。斷線時拿票的 fetch 立刻失敗（不是卡住）。
/**
 * 同一個 window 載入 api-base.js、api.js 與 score-outbox.js；network.offline 時所有請求立刻失敗。
 * outboxFirst 時 score-outbox.js 先載入（#187：兩支誰先載入都可以）。
 */
function withRealApi({ storage = fakeStorage(), network = { offline: false }, outboxFirst = false } = {}) {
  const posts = [];
  const events = new EventTarget();
  const fetch = async (url, opts) => {
    if (network.offline) throw new TypeError('Failed to fetch');
    const body = JSON.parse(opts.body);
    if (url.endsWith('/sessions/ticket')) {
      return { ok: true, status: 200, json: async () => ({ ticket: `T|${opts.headers.Authorization}|${body.submissionId}` }) };
    }
    posts.push(body);
    return { ok: true, status: 201, json: async () => ({ sessionId: 's' }) };
  };
  const window = {
    location: { hostname: 'localhost', protocol: 'http:', pathname: '/app/EFT/single.html', origin: 'http://localhost:5001' },
    localStorage: storage,
    WebGameAuth: { active: true, mode: 'single', players: () => [{ ...ME, token: 'token-0' }], invalidate() {} },
    WebGameTimers: { setTimeout, clearTimeout },
    setTimeout,
    clearTimeout,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    Event,
  };
  const loadOutbox = () => vm.runInNewContext(SOURCE, { window, console: { error() {}, warn() {} } });
  if (outboxFirst) loadOutbox();
  vm.runInNewContext(API_BASE_SOURCE, { window });
  vm.runInNewContext(API_SOURCE, { window, crypto: globalThis.crypto, fetch, AbortController });
  if (!outboxFirst) loadOutbox();
  const pending = () => Object.entries(storage.dump()).filter(([key]) => key.startsWith('webgame_pending_')).map(([, value]) => JSON.parse(value));
  return { instance: window.WebGameOutbox, window, storage, posts, pending };
}

/** 等 check() 回傳真值，最多 timeoutMs。 */
async function until(check, timeoutMs = 1000) {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) return false;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return true;
}

// #187：score-outbox.js 和 api.js 誰先載入都可以。以前 score-outbox.js 先載入的話，載入時的補送找不到
// WebGameApi，什麼都不送也不報錯；現在等 api.js 載完（它最後發出 webgame:api-ready）才補送。
test('score-outbox.js 比 api.js 先載入：等 api.js 載完才補送，照樣送出待送的成績', async () => {
  const storage = fakeStorage({ webgame_pending_1: JSON.stringify({ ...score(ME, 6, { submissionId: 'mine' }), ticket: 'T|Bearer token-0|mine' }) });
  const tab = withRealApi({ storage, outboxFirst: true });
  assert.equal(await until(() => tab.posts.length === 1), true, '載入時的補送要送出待送的成績');
  assert.equal(tab.posts[0].data.submissionId, 'mine');
  assert.equal(await until(() => tab.pending().length === 0), true);
});

test('拿票立刻失敗（斷線）、網路回來後：背景重拿到票補進留底，之後的補送送得進去', async () => {
  const network = { offline: true };
  const tab = withRealApi({ network });
  assert.equal(await tab.instance.submit(score(ME, 3)), false);
  assert.equal('ticket' in tab.pending()[0], false);
  network.offline = false;
  tab.window.dispatchEvent(new Event('online'));
  assert.equal(await until(() => tab.pending()[0]?.ticket), true, '網路回來後留底應補上票');
  assert.equal(tab.pending()[0].ticket, 'T|Bearer token-0|play-1');
  await tab.instance.flush();
  assert.equal(tab.posts.length, 1);
  assert.equal(tab.posts[0].ticket, 'T|Bearer token-0|play-1');
  assert.deepEqual(tab.pending(), []);
});

// #187 錯誤 1：斷線時登入剛好到期，require-student 重新驗證期間 WebGameAuth.active 是 false，
// sessionPlayer 暫時是 -1。背景補拿票不能就此放棄，要等驗證完再拿。
test('背景補拿票遇到登入重新驗證中：不放棄，驗證完、網路回來後補上票', async () => {
  const network = { offline: true };
  const tab = withRealApi({ network });
  assert.equal(await tab.instance.submit(score(ME, 3)), false);
  // 重新驗證中（例如登入到期），網路剛好也回來了。
  tab.window.WebGameAuth.active = false;
  network.offline = false;
  tab.window.dispatchEvent(new Event('online'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(Object.keys(tab.storage.dump()).some((key) => key.startsWith('webgame_sending_')), '驗證期間還在補拿票，送出中標記要留著');
  // 驗證通過。
  tab.window.WebGameAuth.active = true;
  tab.window.dispatchEvent(new Event('online'));
  assert.equal(await until(() => tab.pending()[0]?.ticket), true, '驗證完要補上票');
  assert.equal(tab.pending()[0].ticket, 'T|Bearer token-0|play-1');
});

test('背景等票期間保留送出中標記：別的分頁補送不會先把沒票的那筆送出去', async () => {
  const network = { offline: true };
  const storage = fakeStorage();
  const tab = withRealApi({ storage, network });
  assert.equal(await tab.instance.submit(score(ME, 3)), false);
  assert.equal(Object.keys(storage.dump()).some((key) => key.startsWith('webgame_sending_webgame_pending_')), true);
  // 網路回來的一瞬間，另一個分頁（例如選遊戲頁）載入、補送，票還沒補拿到。
  network.offline = false;
  const other = outbox({ storage });
  await other.instance.flush();
  assert.deepEqual(other.calls, []);
  // 收尾：讓這一頁的背景補拿結束。
  tab.window.dispatchEvent(new Event('online'));
  assert.equal(await until(() => tab.pending()[0]?.ticket), true);
  assert.equal(await until(() => !Object.keys(storage.dump()).some((key) => key.startsWith('webgame_sending_'))), true, '拿到票後要拿掉送出中標記');
});

test('補送不拿票：送出的是暫存原本的內容', async () => {
  const ticketed = { ...score(ME, 3, { submissionId: 'play-a' }), ticket: 'OLD' };
  const bare = score(ME, 6, { submissionId: 'play-b' });
  const tickets = ticketApi({ attached: 'NEW', ensured: (payload) => Promise.resolve({ ...payload, ticket: 'NEW' }) });
  const { instance, calls } = outbox({
    stored: { webgame_pending_1_a: JSON.stringify(ticketed), webgame_pending_2_b: JSON.stringify(bare) },
    api: tickets.api,
  });
  await instance.flush();
  assert.equal(tickets.counts.attach + tickets.counts.ensure, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.map((call) => call.payload))), [ticketed, bare]);
});

// ---------------------------------------------------------------------------
// #139：被退回的成績記下原因、只給本人看、可以清除，並回報後端讓老師平台看得到。
// ---------------------------------------------------------------------------

// #150：選遊戲頁的進度與遊戲的起始關都要等補送結束才查報表，但補送卡住時不能一直等。
test('settled：補送結束就結束；連不上也不 reject；卡住時最多等 3 秒', async () => {
  const stored = { webgame_pending_1: JSON.stringify(score(ME, 3)) };
  const sent = outbox({ stored });
  await sent.instance.settled();
  assert.deepEqual(sent.pending(), []);

  await outbox({ stored, respond: () => { throw new TypeError('Failed to fetch'); } }).instance.settled();

  const timers = [];
  const stuck = outbox({
    stored,
    respond: () => new Promise(() => {}),
    extra: { WebGameTimers: { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {} } },
  });
  const waiting = stuck.instance.settled();
  assert.deepEqual(timers.map(({ ms }) => ms), [3000]);
  timers[0].fn();
  await waiting;
});

/** 有 clone().json() 的假回應，像 fetch 的 Response。 */
function response(status, body) {
  return { status, ok: status >= 200 && status < 300, clone: () => ({ json: async () => body }), json: async () => body };
}

test('被退回時記下後端給的原因：detail 字串，或 422 的欄位錯誤', async () => {
  for (const [body, reason] of [
    [{ detail: '缺少成績票' }, '缺少成績票'],
    [{ detail: [{ loc: ['body', 'data', 'currentDay'], msg: '第幾天必須是 1 到 24' }, { loc: ['body', 'lessonId'], msg: 'Field required' }] },
      'data.currentDay：第幾天必須是 1 到 24；lessonId：Field required'],
    [{ unexpected: true }, null],
  ]) {
    const { instance, rejected } = outbox({
      stored: { webgame_pending_1: JSON.stringify(score(ME, 3)) },
      api: { submitSession: async () => response(422, body) },
    });
    await instance.flush();
    assert.equal(rejected()[0].rejection.reason, reason);
  }
});

// 從賽道攔截原本自己的送出模組（DCCS_*/js/net/client.js）的測試移過來（#187）：回應本文卡住也要有個盡頭。
// 讀退回原因時 submitSession 的逾時已經結束（它在拿到回應標頭就停表），所以讀原因要自己限時（不受遊戲暫停影響的計時器）。
test('被退回的回應本文一直讀不完：限時放棄讀原因，照樣移到被退回、回 false，不會一直等', async () => {
  const timers = [];
  const stuck = { status: 422, ok: false, clone: () => ({ json: () => new Promise(() => {}) }), json: () => new Promise(() => {}) };
  const { instance, rejected, pending } = outbox({
    api: { submitSession: async () => stuck },
    extra: { WebGameTimers: { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {} } },
  });
  let settled = null;
  const saving = instance.submit(score(ME, 3)).then((saved) => { settled = saved; });
  for (let i = 0; i < 20 && timers.length === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(timers.length, 1, '讀原因時開始計時');
  assert.ok(timers[0].ms > 0 && timers[0].ms <= 10000);
  assert.equal(settled, null, '時間還沒到就還在讀');
  timers[0].fn();
  await saving;
  assert.equal(settled, false);
  assert.equal(pending().length, 0);
  assert.equal(rejected().length, 1);
  assert.equal(rejected()[0].rejection.status, 422);
  assert.equal(rejected()[0].rejection.reason, null);
});

test('listOwnRejected／clearOwnRejected：只看得到、只清得掉目前登入學生自己的；待補送的不動', () => {
  const mineEft = score(ME, 3, { submissionId: 'a' });
  const mineDccs = { lessonId: 'lesson_DCCS', data: { ...ME, mode: 'double', submissionId: 'b', stats: [] } };
  const partners = score(PARTNER, 3, { submissionId: 'c' });
  const theirs = score(OTHER, 3, { submissionId: 'd' });
  const pendingMine = score(ME, 6, { submissionId: 'e' });
  const stored = {
    webgame_rejected_1: JSON.stringify(mineEft),
    webgame_rejected_2: JSON.stringify(mineDccs),
    webgame_rejected_3: JSON.stringify(partners),
    webgame_rejected_4: JSON.stringify(theirs),
    webgame_pending_5: JSON.stringify(pendingMine),
  };
  const single = outbox({ stored, respond: () => 500 });
  assert.deepEqual(Array.from(single.instance.listOwnRejected(), ({ key }) => key), ['webgame_rejected_1', 'webgame_rejected_2']);
  const double = outbox({ stored, bodies: [ME, PARTNER], mode: 'double', respond: () => 500 });
  assert.deepEqual(Array.from(double.instance.listOwnRejected(), ({ key }) => key), ['webgame_rejected_1', 'webgame_rejected_2', 'webgame_rejected_3']);

  assert.equal(single.instance.clearOwnRejected(), 2);
  const left = Object.keys(single.storage.dump()).filter((key) => !key.startsWith('webgame_sending_')).sort();
  assert.deepEqual(left, ['webgame_pending_5', 'webgame_rejected_3', 'webgame_rejected_4']);
});

test('沒有學生登入時 listOwnRejected 是空的', () => {
  const { instance } = outbox({ stored: { webgame_rejected_1: JSON.stringify(score(ME, 3)) }, bodies: [] });
  assert.equal(instance.listOwnRejected().length, 0);
  assert.equal(instance.clearOwnRejected(), 0);
});

/** 可設定回應的假 WebGameApi.authPost；記下每次的路徑、token 與本文。 */
function fakePost(respond = () => response(201, { recorded: true })) {
  const requests = [];
  const authPost = async (path, token, body) => {
    requests.push({ path, token, body: JSON.parse(JSON.stringify(body)) });
    return respond(requests.length);
  };
  return { authPost, requests };
}

function reporting(options = {}, respond) {
  const net = fakePost(respond);
  const box = outbox({ ...options, api: { authPost: net.authPost } });
  const entry = (key) => JSON.parse(box.storage.getItem(key));
  return { ...box, ...net, entry };
}

test('回報：本人被退回的成績用本人的 token 回報摘要，成功後標記 reported，不再回報', async () => {
  const mine = { ...score(ME, 3, { submissionId: 'play-a', currentDay: 4, endTime: 1765000060000 }), ticket: 'SECRET-TICKET',
    rejection: { status: 400, reason: '缺少成績票', at: 1 } };
  const partners = { ...score(PARTNER, 6, { submissionId: 'play-b', mode: 'double' }), rejection: { status: 409, reason: '已達上限', at: 2 } };
  const theirs = { ...score(OTHER, 3, { submissionId: 'play-c' }), rejection: { status: 400, reason: 'x', at: 3 } };
  const { instance, requests, entry } = reporting({
    stored: {
      webgame_rejected_1: JSON.stringify(mine),
      webgame_rejected_2: JSON.stringify(partners),
      webgame_rejected_3: JSON.stringify(theirs),
    },
    bodies: [ME, PARTNER],
    mode: 'double',
  });

  assert.equal(await instance.reportRejected(), 2);
  assert.deepEqual(requests.map(({ path, token }) => [path, token]), [
    ['/sessions/rejections', 'token-0'],
    ['/sessions/rejections', 'token-1'],
  ]);
  assert.deepEqual(requests[0].body, {
    lessonId: '1140908_EFT', submissionId: 'play-a', mode: 'single', currentDay: 4, stage: 3,
    endTime: 1765000060000, status: 400, reason: '缺少成績票',
  });
  assert.equal(JSON.stringify(requests).includes('SECRET-TICKET'), false);
  assert.equal(entry('webgame_rejected_1').rejection.reported, true);
  assert.equal(entry('webgame_rejected_1').rejection.reason, '缺少成績票');
  assert.equal(entry('webgame_rejected_3').rejection.reported, undefined);

  assert.equal(await instance.reportRejected(), 0);
  assert.equal(requests.length, 2);
});

test('回報：沒有 rejection 欄位的被退回成績（舊版留下的）也回報，狀態碼與原因是 null', async () => {
  const dccs = { lessonId: 'lesson_DCCS', data: { ...ME, mode: 'single', submissionId: 'd-1', stats: [{ apiname: 'DCCS_stage', value: 6 }] } };
  const { instance, requests, entry } = reporting({ stored: { webgame_rejected_1: JSON.stringify(dccs) } });

  await instance.reportRejected();

  assert.equal(requests[0].body.status, null);
  assert.equal(requests[0].body.reason, null);
  assert.equal(requests[0].body.stage, 6);
  assert.equal(entry('webgame_rejected_1').rejection.reported, true);
});

test('回報：後端沒記（已達上限）就不標記；連不上、5xx 就停，下次再試', async () => {
  const stored = {
    webgame_rejected_1: JSON.stringify(score(ME, 3, { submissionId: 'a' })),
    webgame_rejected_2: JSON.stringify(score(ME, 3, { submissionId: 'b' })),
  };
  const full = reporting({ stored }, () => response(201, { recorded: false }));
  assert.equal(await full.instance.reportRejected(), 0);
  assert.equal(full.requests.length, 2);
  assert.equal(full.entry('webgame_rejected_1').rejection, undefined);

  const down = reporting({ stored }, () => response(503, {}));
  await down.instance.reportRejected();
  assert.equal(down.requests.length, 1);

  const offline = reporting({ stored }, () => { throw new TypeError('Failed to fetch'); });
  await offline.instance.reportRejected();
  assert.equal(offline.requests.length, 1);
  assert.equal(offline.entry('webgame_rejected_1').rejection, undefined);
});

test('回報途中被清掉的不會被寫回來', async () => {
  let box;
  box = reporting({ stored: { webgame_rejected_1: JSON.stringify(score(ME, 3)) } }, () => {
    box.instance.clearOwnRejected();
    return response(201, { recorded: true });
  });
  await box.instance.reportRejected();
  assert.equal(box.storage.getItem('webgame_rejected_1'), null);
});

test('補送完在背景回報：剛被退回的那筆帶著原因回報', async () => {
  const net = fakePost();
  const { instance, rejected } = outbox({
    stored: { webgame_pending_1: JSON.stringify(score(ME, 3, { submissionId: 'z' })) },
    api: { submitSession: async () => response(400, { detail: '缺少成績票' }), authPost: net.authPost },
  });
  await instance.flush();
  await instance.reportRejected();
  assert.equal(net.requests.length, 1);
  assert.equal(net.requests[0].body.reason, '缺少成績票');
  assert.equal(rejected()[0].rejection.reported, true);
});

// ---------------------------------------------------------------------------
// #187：每款遊戲只呼叫 submit，同一局的去重、等票、重試都在這裡。submit 回 true（後端收下了）或 false
// （沒存好：留在這台電腦、被退回或拿不到票），不丟錯誤；原因看 rejectedByServer()、missingTicket()、keptLocally()。
// ---------------------------------------------------------------------------

test('submit 回 true／false，不丟錯誤：201 才算存好，其餘（含 200、連不上）都是沒存好、留在這台電腦', async () => {
  for (const [status, expected] of [[201, true], [200, false], [500, false], [422, false], ['network', false]]) {
    const { instance, pending, rejected } = outbox({
      respond: () => { if (status === 'network') throw new TypeError('Failed to fetch'); return status; },
    });
    assert.equal(await instance.submit(score(ME, 3)), expected, `HTTP ${status}`);
    assert.equal(pending().length + rejected().length, expected ? 0 : 1, `HTTP ${status}`);
  }
});

test('submit：沒給 timeoutMs 時用 WebGameApi.SAVE_TIMEOUT_MS', async () => {
  const { instance, calls } = outbox();
  await instance.submit(score(ME, 3), { player: 1 });
  assert.equal(calls[0].opts.timeoutMs, 10000);
  assert.equal(calls[0].opts.player, 1);
});

test('同一局已經存好的關卡（或更低的）：不再送，直接回 true', async () => {
  const { instance, calls } = outbox();
  assert.equal(await instance.submit(score(ME, 3)), true);
  assert.equal(await instance.submit(score(ME, 3)), true);
  assert.equal(calls.length, 1);
  assert.equal(await instance.submit(score(ME, 6)), true);
  assert.equal(await instance.submit(score(ME, 3)), true);
  assert.equal(calls.length, 2);
  // 別的學生、別的一局照送。
  await instance.submit(score(ME, 3, { submissionId: 'play-2' }));
  assert.equal(calls.length, 3);
});

test('同一局同一關（或更低的）還在送：不另送，等那一次的結果；更高的關卡照送', async () => {
  const replies = [];
  const { instance, calls } = outbox({ respond: () => { const reply = deferred(); replies.push(reply); return reply.promise; } });
  const first = instance.submit(score(ME, 3));
  const again = instance.submit(score(ME, 3));
  const higher = instance.submit(score(ME, 6));
  const lower = instance.submit(score(ME, 3));
  // 先等過 ensureTicket（沒有票時照樣送），請求才送出。
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);
  replies[0].resolve(500);
  replies[1].resolve(201);
  assert.deepEqual([await first, await again, await higher, await lower], [false, false, true, true]);
});

test('送失敗之後再存同一關：重送（同一個 submissionId）', async () => {
  let status = 500;
  const { instance, calls, pending } = outbox({ respond: () => status });
  assert.equal(await instance.submit(score(ME, 3)), false);
  status = 201;
  assert.equal(await instance.submit(score(ME, 3)), true);
  assert.equal(calls.length, 2);
  assert.deepEqual(pending(), []);
});

test('同一局被後端永久拒絕的關卡：再試一次不再送（送了也一樣被拒），仍回 false 並算被拒、已留底', async () => {
  const { instance, calls } = outbox({ respond: () => 422 });
  assert.equal(await instance.submit(score(ME, 3)), false);
  instance.resetFailures();
  assert.equal(await instance.submit(score(ME, 3)), false);
  assert.equal(calls.length, 1);
  assert.equal(instance.rejectedByServer(), true);
  assert.equal(instance.keptLocally(), true);
  // 更高的關卡是另一筆成績，照送。
  await instance.submit(score(ME, 6));
  assert.equal(calls.length, 2);
});

test('雙人：兩位共用 submissionId，各算各的（一位存好不代表另一位存好）', async () => {
  const { instance, calls } = outbox({ bodies: [ME, PARTNER], mode: 'double', respond: (payload) => (payload.data.caseId === ME.caseId ? 201 : 500) });
  assert.equal(await instance.submit(score(ME, 3, { mode: 'double' }), { player: 1 }), true);
  assert.equal(await instance.submit(score(PARTNER, 3, { mode: 'double' }), { player: 2 }), false);
  assert.equal(await instance.submit(score(PARTNER, 3, { mode: 'double' }), { player: 2 }), false);
  assert.equal(calls.length, 3);
});
