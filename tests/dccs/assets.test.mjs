// core/assets.js 的 Node 單元測試：讀 manifest 的逾時與重試、manifest 列出哪些圖。不需要瀏覽器。
// 用假的 fetch 決定每次請求是成功、失敗還是卡住（永遠不回應）。
// 圖片的等待、重試與錯誤畫面走 shared/image-wait.js，在 asset-loading.spec.mjs 用瀏覽器測。
//
// 執行（根目錄）：npm run test:unit

import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';

// 測試用的短逾時，讓「卡住」的情況幾十毫秒就結束。
const FAST = { timeoutMs: 30 };

async function importAssets() {
  return import(new URL('../../DCCS/js/core/assets.js', import.meta.url).href);
}

const MANIFEST = {
  backgrounds: { bg: 'assets/bg.png' },
  shapes: [{ id: 'circle', src: 'assets/circle.png' }],
  categories: [{ images: [{ id: 'cat', src: 'assets/cat.png' }, { id: 'dog', src: 'assets/dog.png' }] }],
};

function fakeFetch(plan) {
  const calls = [];
  globalThis.fetch = (url, { signal } = {}) => {
    calls.push(url);
    const outcome = plan(calls.length - 1);
    if (outcome === 'hang') {
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    if (outcome === 'error') return Promise.reject(new TypeError('Failed to fetch'));
    if (typeof outcome === 'number') return Promise.resolve({ ok: false, status: outcome });
    return Promise.resolve({ ok: true, json: async () => outcome });
  };
  return calls;
}

afterEach(() => {
  delete globalThis.fetch;
});

test('manifest 等 10 秒，失敗重試 1 次', async () => {
  const assets = await importAssets();
  assert.equal(assets.MANIFEST_TIMEOUT_MS, 10000);
  assert.equal(assets.RETRIES, 1);
});

test('listImages：背景、shapes 與各類別的圖都要預載', async () => {
  const { listImages } = await importAssets();

  assert.deepEqual(listImages(MANIFEST), [
    { id: 'bg', src: 'assets/bg.png' },
    { id: 'circle', src: 'assets/circle.png' },
    { id: 'cat', src: 'assets/cat.png' },
    { id: 'dog', src: 'assets/dog.png' },
  ]);
  assert.deepEqual(listImages({}), []);
});

test('loadManifest 成功回傳 JSON', async () => {
  const { loadManifest } = await importAssets();
  fakeFetch(() => ({ shapes: [] }));

  assert.deepEqual(await loadManifest('manifest.json', FAST), { shapes: [] });
});

test('loadManifest 第一次失敗會重試', async () => {
  const { loadManifest } = await importAssets();
  const calls = fakeFetch((index) => (index === 0 ? 'error' : { ok: 1 }));

  assert.deepEqual(await loadManifest('manifest.json', FAST), { ok: 1 });
  assert.equal(calls.length, 2);
});

test('loadManifest 卡住時逾時並重試，仍卡住就 reject，訊息記下是逾時', async () => {
  const { loadManifest } = await importAssets();
  const calls = fakeFetch(() => 'hang');

  await assert.rejects(loadManifest('manifest.json', FAST), /manifest\.json \(timed out\)/);
  assert.equal(calls.length, 2);
});

test('loadManifest 遇到 HTTP 錯誤，訊息帶檔名與狀態碼', async () => {
  const { loadManifest } = await importAssets();
  fakeFetch(() => 404);

  await assert.rejects(loadManifest('manifest.json', FAST), /manifest\.json \(404\)/);
});
