// WebGameAssetsUsed：動物追擊令與漂浮泡泡記下每局看到的素材圖，隨成績送出（#154）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

const SOURCE = fs.readFileSync(`${SITE_ROOT}/shared/assets-used.js`, 'utf8');

function load() {
  const context = { URL };
  context.globalThis = context;
  vm.runInNewContext(SOURCE, context);
  return context.WebGameAssetsUsed;
}

// vm 裡建立的物件跟測試這邊的原型不同，先轉成一般的 JSON 再比。
const plain = (value) => JSON.parse(JSON.stringify(value));

const UPLOAD_CAT = 'https://assets.example/uploads/S001/DAT/%E8%B2%93-20261218.png';
const UPLOAD_DOG = 'https://assets.example/uploads/S001/DAT/dog-20261218.png';
const BUILTIN_RABBIT = 'assets/animals/rabbit.webp';

test('上傳的圖記網址最後一段（解碼），內建圖片記 builtin: 加檔名', () => {
  const { assetName } = load();

  assert.equal(assetName(UPLOAD_CAT), '貓-20261218.png');
  assert.equal(assetName('http://assets.example/a/b.png?x=1#y'), 'b.png');
  assert.equal(assetName(BUILTIN_RABBIT), 'builtin:rabbit.webp');
  assert.equal(assetName('../shared/assets/arrow/箭頭00.webp?v=2'), 'builtin:箭頭00.webp');
  assert.equal(assetName('assets/arrow/%E7%AE%AD%E9%A0%AD01.webp'), 'builtin:箭頭01.webp');
});

test('編碼壞掉的檔名保留原字串，不丟例外', () => {
  const { assetName } = load();

  assert.equal(assetName('https://a.example/x/%E8.png'), '%E8.png');
  assert.equal(assetName('assets/%E8.png'), 'builtin:%E8.png');
});

test('超過 255 字的檔名照字元截斷，不會切出半個 emoji（後端存不進半個字）', () => {
  const { assetName } = load();
  const name = assetName(`https://a.example/uploads/${'x'.repeat(254)}😀😀.png`);

  assert.equal(name, `${'x'.repeat(254)}😀`);
});

test('檔名最多 255 個字', () => {
  const { assetName } = load();

  assert.equal(assetName(`https://a.example/${'x'.repeat(300)}.png`).length, 255);
});

test('依出現順序記下看到的圖，不重複；沒有載不到的圖就不帶 failed', () => {
  const tracker = load().createTracker();

  tracker.markShown(UPLOAD_CAT);
  tracker.markShown(BUILTIN_RABBIT);
  tracker.markShown(UPLOAD_CAT);

  assert.deepEqual(plain(tracker.snapshot()), { shown: ['貓-20261218.png', 'builtin:rabbit.webp'], fallback: null });
});

test('沒有可記的 src 就略過', () => {
  const tracker = load().createTracker();

  for (const src of ['', null, undefined, 42]) tracker.markShown(src);

  assert.deepEqual(plain(tracker.snapshot()), { shown: [], fallback: null });
});

test('上傳的圖載不到：記進 failed，fallback 是 image-failed', () => {
  const tracker = load().createTracker();

  tracker.markFailed(UPLOAD_DOG);
  tracker.markFailed(UPLOAD_DOG);
  tracker.markFailed('assets/animals/cat.webp');

  assert.deepEqual(plain(tracker.snapshot()), { shown: [], fallback: 'image-failed', failed: ['dog-20261218.png'] });
});

test('素材清單層級的原因優先於 image-failed，且只記第一個', () => {
  const tracker = load().createTracker();

  tracker.markFailed(UPLOAD_DOG);
  tracker.setFallback(null);
  tracker.setFallback('asset-timeout');
  tracker.setFallback('asset-unavailable');

  assert.deepEqual(plain(tracker.snapshot()), {
    shown: [], fallback: 'asset-timeout', failed: ['dog-20261218.png'],
  });
});

test('新的一局清空看過的圖，保留 fallback 與 failed', () => {
  const tracker = load().createTracker();
  tracker.setFallback('asset-unavailable');
  tracker.markFailed(UPLOAD_DOG);
  tracker.markShown(UPLOAD_CAT);

  tracker.startRound();
  tracker.markShown(BUILTIN_RABBIT);

  assert.deepEqual(plain(tracker.snapshot()), {
    shown: ['builtin:rabbit.webp'], fallback: 'asset-unavailable', failed: ['dog-20261218.png'],
  });
});

test('取出的快照不會被之後的紀錄改到', () => {
  const tracker = load().createTracker();
  tracker.markShown(UPLOAD_CAT);

  const midway = tracker.snapshot();
  tracker.markShown(BUILTIN_RABBIT);
  tracker.markFailed(UPLOAD_DOG);

  assert.deepEqual(plain(midway), { shown: ['貓-20261218.png'], fallback: null });
});

test('每份清單最多 50 個（後端的上限）', () => {
  const tracker = load().createTracker();

  for (let i = 0; i < 60; i += 1) {
    tracker.markShown(`https://a.example/${i}.png`);
    tracker.markFailed(`https://a.example/f${i}.png`);
  }

  const snapshot = tracker.snapshot();
  assert.equal(snapshot.shown.length, 50);
  assert.equal(snapshot.failed.length, 50);
});

test('兩個紀錄器各記各的（雙人版每位玩家一個）', () => {
  const { createTracker } = load();
  const first = createTracker();
  const second = createTracker();

  first.markShown(UPLOAD_CAT);
  second.markShown(UPLOAD_DOG);

  assert.deepEqual(plain(first.snapshot()).shown, ['貓-20261218.png']);
  assert.deepEqual(plain(second.snapshot()).shown, ['dog-20261218.png']);
});
