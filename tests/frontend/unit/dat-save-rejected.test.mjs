// shared/dat-save.js：後端明確拒絕（422 等）時換一句訊息，不叫學生一直重試（#125 第 1 項）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../site.mjs';

const SOURCE = fs.readFileSync(`${SITE_ROOT}/shared/dat-save.js`, 'utf8');
const PAYLOAD = { lessonId: '1140908_DAT', data: { grade: 'G1', caseId: 'S01', school: 'A', stats: [] } };

function saver(status) {
  const changes = [];
  const window = {
    WebGameApi: { newSubmissionId: () => 'play-1' },
    WebGameOutbox: {
      submit: async () => ({ ok: status >= 200 && status < 300, status, json: async () => ({ sessionId: 1 }) }),
      isPermanentRejection: (code) => code >= 400 && code < 500 && ![401, 403, 408, 429].includes(code),
    },
    WebGameTimers: { setTimeout, clearTimeout },
  };
  vm.runInNewContext(SOURCE, { window, setTimeout, clearTimeout, AbortController, JSON, Promise, Map });
  return { save: window.DatSave.create({ url: '/api/sessions', onChange: (change) => changes.push(change) }), changes };
}

// 重試也不會成功，所以不給重試鈕；再存一次（離開、回大廳）直接放行，學生不會被困在遊戲頁。
test('後端回 422：顯示「系統沒有收下這筆成績，請告訴老師」，狀態仍是 failed、不給重試、離開放行', async () => {
  const { save, changes } = saver(422);
  assert.equal(await save.save(3, PAYLOAD, 1), false);
  const last = changes.at(-1);
  assert.equal(last.status, 'failed');
  assert.equal(last.message, '系統沒有收下這筆成績，請告訴老師');
  assert.equal(last.retryable, false);
  assert.equal(await save.save(3, PAYLOAD, 1), true);
  assert.equal(save.canRestart(), true);
});

test('後端回 500：維持「成績儲存失敗，請重試」', async () => {
  const { save, changes } = saver(500);
  assert.equal(await save.save(3, PAYLOAD, 1), false);
  assert.equal(changes.at(-1).message, '成績儲存失敗，請重試');
});

test('後端回 201：成績已儲存', async () => {
  const { save, changes } = saver(201);
  assert.equal(await save.save(3, PAYLOAD, 1), true);
  assert.equal(changes.at(-1).message, '成績已儲存');
});
