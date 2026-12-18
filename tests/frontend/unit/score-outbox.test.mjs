// shared/score-outbox.js：送不出去的成績留在 localStorage，之後補送（#125 第 3 項）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../site.mjs';

const SOURCE = fs.readFileSync(`${SITE_ROOT}/shared/score-outbox.js`, 'utf8');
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

/** respond(payload, opts) 回傳 HTTP 狀態碼，或丟出錯誤（連不上）。 */
function outbox({ stored = {}, bodies = [ME], mode = 'single', respond = () => 201 } = {}) {
  const storage = fakeStorage(stored);
  const calls = [];
  const same = (a, b) => a.grade === b.grade && a.caseId === b.caseId && a.school === b.school;
  const window = {
    localStorage: storage,
    WebGameAuth: { active: true, session: { mode, bodies: bodies.map((body) => ({ role: 'student', ...body })), tokens: bodies.map((_, i) => `token-${i}`) } },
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
    },
  };
  vm.runInNewContext(SOURCE, { window, console: { error() {}, warn() {} } });
  const pending = () => Object.entries(storage.dump()).filter(([key]) => key.startsWith('webgame_pending_')).map(([, value]) => JSON.parse(value));
  const rejected = () => Object.entries(storage.dump()).filter(([key]) => key.startsWith('webgame_rejected_')).map(([, value]) => JSON.parse(value));
  return { instance: window.WebGameOutbox, storage, calls, pending, rejected };
}

test('連不上後端：成績留在 localStorage，錯誤照樣丟給呼叫端，暫存沒有 token', async () => {
  const { instance, pending, storage } = outbox({ respond: () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(instance.submit(score(ME, 3), { timeoutMs: 10 }), /Failed to fetch/);
  assert.deepEqual(pending(), [score(ME, 3)]);
  assert.equal(JSON.stringify(storage.dump()).includes('token'), false);
  assert.equal(instance.pendingCount(), 1);
});

test('後端回 500：回應照樣交給呼叫端，成績留著；重送成功後刪掉', async () => {
  let status = 500;
  const { instance, pending, calls } = outbox({ respond: () => status });
  const failed = await instance.submit(score(ME, 3), { player: 1 });
  assert.equal(failed.status, 500);
  assert.equal(calls[0].opts.player, 1);
  assert.equal(pending().length, 1);
  status = 201;
  const saved = await instance.submit(score(ME, 3));
  assert.equal(saved.status, 201);
  assert.deepEqual(pending(), []);
  assert.equal(instance.pendingCount(), 0);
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
    assert.deepEqual(rejected(), [bad], `HTTP ${status}`);
    assert.equal(result.rejected, 1);
    assert.equal(result.sent, 1);
  }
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
  const res = await instance.submit(score(ME, 3));
  assert.equal(res.status, 500);
  assert.equal(instance.pendingCount(), 0);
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
test('listAllRejected：四款遊戲與賽道攔截的被拒成績都列出，不分學生；賽道攔截壞掉的資料不刪', async () => {
  const dccs = { lessonId: 'lesson_DCCS', data: { ...OTHER, mode: 'single', stats: [] } };
  const { instance, storage } = outbox({
    stored: {
      webgame_rejected_1: JSON.stringify(score(ME, 3)),
      webgame_pending_2: JSON.stringify(score(ME, 6, { submissionId: 'still-pending' })),
      dccs_rejected_3: JSON.stringify(dccs),
      dccs_rejected_4: '{壞掉',
    },
    respond: () => 500,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(instance.listAllRejected())), [
    { key: 'webgame_rejected_1', payload: score(ME, 3) },
    { key: 'dccs_rejected_3', payload: dccs },
  ]);
  assert.equal(storage.getItem('dccs_rejected_4'), '{壞掉');
});

// 賽道攔截的待送成績（dccs_pending_*）原本只在開啟賽道攔截時補送；選遊戲頁與其他遊戲載入時也要送。
test('補送：賽道攔截的 dccs_pending_* 也一起送，成功後刪掉；別的學生的留著', async () => {
  const mine = { lessonId: 'lesson_DCCS', data: { ...ME, mode: 'single', submissionId: 'dccs-1', stats: [] } };
  const theirs = { lessonId: 'lesson_DCCS', data: { ...OTHER, mode: 'single', submissionId: 'dccs-2', stats: [] } };
  const { instance, calls, storage } = outbox({
    stored: { dccs_pending_1: JSON.stringify(mine), dccs_pending_2: JSON.stringify(theirs) },
  });
  const result = await instance.flush();
  assert.equal(result.sent, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.map((call) => call.payload))), [mine]);
  assert.equal(storage.getItem('dccs_pending_1'), null);
  assert.equal(storage.getItem('dccs_pending_2'), JSON.stringify(theirs));
});

test('補送：賽道攔截的成績被永久拒絕時移到 dccs_rejected_*', async () => {
  const mine = { lessonId: 'lesson_DCCS', data: { ...ME, mode: 'single', submissionId: 'dccs-1', stats: [] } };
  const { instance, storage } = outbox({ stored: { dccs_pending_1: JSON.stringify(mine) }, respond: () => 422 });
  const result = await instance.flush();
  assert.equal(result.rejected, 1);
  assert.equal(storage.getItem('dccs_pending_1'), null);
  assert.equal(storage.getItem('dccs_rejected_1'), JSON.stringify(mine));
});
