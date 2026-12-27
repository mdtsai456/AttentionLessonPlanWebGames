// WebGameApi.fetchAssets 的 files：動物追擊令與漂浮泡泡共用的學生素材清單（後端 /api/assets/me）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';
import { webGameTimers } from '../support/timers.mjs';

const API = fs.readFileSync(`${SITE_ROOT}/shared/api.js`, 'utf8');

// 前面幾則只看素材清單；查不到時記的原因（fallback）在檔案後面的 fetchAssets 測試。
const files = async (request) => Array.from((await request).files);

function body(game, files) {
  return { [game]: { assets: { files } } };
}

function ok(json) {
  return { ok: true, status: 200, json: async () => json };
}

function harness(fetchImpl = async () => ok({}), { tokens = ['one', 'two'], auth = true } = {}) {
  const calls = [];
  const timers = new Map();
  let nextTimer = 0;
  let invalidated = false;
  const window = {
    location: { hostname: 'example.test', protocol: 'https:', pathname: '/app/DAT/single.html', origin: 'https://example.test' },
    WebGameTimers: webGameTimers({
      setTimeout(fn) { const id = ++nextTimer; timers.set(id, fn); return id; },
      clearTimeout(id) { timers.delete(id); },
    }),
  };
  if (auth) {
    window.WebGameAuth = {
      active: true,
      mode: tokens.length > 1 ? 'double' : 'single',
      players: () => tokens.map((token) => ({ token })),
      invalidate() { invalidated = true; },
    };
  }
  vm.runInNewContext(API, {
    window,
    AbortController,
    URL,
    fetch: (url, options) => { calls.push({ url, ...options }); return fetchImpl(url, options); },
  });
  return {
    api: window.WebGameApi,
    calls,
    timers,
    invalidated: () => invalidated,
    expire() { for (const fn of [...timers.values()]) fn(); },
  };
}

test('用該玩家自己的 token 向後端 /assets/me 要素材，只回指定遊戲的清單', async () => {
  const run = harness(async () => ok({
    ...body('DAT', ['https://assets.example/uploads/S007/DAT/cat.png']),
    ...body('EFT', ['https://assets.example/uploads/S007/EFT/arrow.png']),
  }));

  assert.deepEqual(await files(run.api.fetchAssets('DAT', { player: 2 })), [
    'https://assets.example/uploads/S007/DAT/cat.png',
  ]);
  assert.equal(run.calls[0].url, '/api/assets/me');
  assert.equal(run.calls[0].headers.Authorization, 'Bearer two');

  assert.deepEqual(await files(run.api.fetchAssets('EFT')), [
    'https://assets.example/uploads/S007/EFT/arrow.png',
  ]);
  assert.equal(run.calls[1].headers.Authorization, 'Bearer one');
  assert.equal(run.timers.size, 0);
});

test('只留完整的 http／https 網址', async () => {
  const run = harness(async () => ok(body('DAT', [
    ' https://assets.example/a.png ', 'http://assets.example/b.png', '/uploads/relative.png',
    null, {}, 42, '', '  ', 'javascript:alert(1)', 'data:image/png;base64,abc', 'ftp://example/c.png', 'https://',
  ])));

  assert.deepEqual(await files(run.api.fetchAssets('DAT')), [
    'https://assets.example/a.png', 'http://assets.example/b.png',
  ]);
});

test('沒有這位玩家的登入 token 時不呼叫後端，回空清單', async () => {
  for (const options of [{ tokens: ['one'] }, { auth: false }, { tokens: ['', ''] }]) {
    const run = harness(undefined, options);
    const player = options.tokens && options.tokens.length === 1 ? 2 : 1;
    assert.deepEqual(await files(run.api.fetchAssets('DAT', { player })), []);
    assert.equal(run.calls.length, 0);
  }
});

test('HTTP 錯誤、壞 JSON、格式不對與斷線都回空清單', async () => {
  const failures = [
    async () => ({ ok: false, status: 500, json: async () => ({}) }),
    async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad JSON'); } }),
    async () => ok(null),
    async () => ok(body('DAT', 'a.png')),
    async () => { throw new TypeError('offline'); },
  ];
  for (const fetchImpl of failures) {
    const run = harness(fetchImpl);
    assert.deepEqual(await files(run.api.fetchAssets('DAT')), []);
    assert.equal(run.timers.size, 0);
    assert.equal(run.invalidated(), false);
  }
});

test('401 和其他 API 一樣清除登入，回空清單', async () => {
  const run = harness(async () => ({ ok: false, status: 401, json: async () => ({}) }));

  assert.deepEqual(await files(run.api.fetchAssets('EFT')), []);
  assert.equal(run.invalidated(), true);
});

test('逾時回空清單並 abort，不依賴 fetch 遵從 abort', async () => {
  let signal;
  const run = harness((_url, options) => { signal = options.signal; return new Promise(() => {}); });

  const result = run.api.fetchAssets('DAT', { timeoutMs: 20 });
  await Promise.resolve();
  run.expire();

  assert.deepEqual(await files(result), []);
  assert.equal(signal.aborted, true);
  assert.equal(run.timers.size, 0);
});

test('逾時期限涵蓋 response.json，晚到的內容不會換掉空清單', async () => {
  let finishBody;
  const run = harness(async () => ({ ok: true, status: 200, json: () => new Promise((resolve) => { finishBody = resolve; }) }));

  const result = run.api.fetchAssets('DAT', { timeoutMs: 20 });
  await Promise.resolve();
  await Promise.resolve();
  run.expire();

  assert.deepEqual(await files(result), []);
  finishBody(body('DAT', ['https://assets.example/late.png']));
  await Promise.resolve();
  assert.equal(run.timers.size, 0);
});

// WebGameApi.fetchAssets：除了清單，還回報有沒有因為素材服務出錯而改用內建圖片（#154）。
const plain = (value) => JSON.parse(JSON.stringify(value));

test('fetchAssets：查成功回清單與 fallback null；老師沒上傳也是 null', async () => {
  const withFiles = harness(async () => ok({ available: true, ...body('DAT', ['https://assets.example/cat.png']) }));
  assert.deepEqual(plain(await withFiles.api.fetchAssets('DAT')), { files: ['https://assets.example/cat.png'], fallback: null });

  const empty = harness(async () => ok({ available: true, ...body('DAT', []) }));
  assert.deepEqual(plain(await empty.api.fetchAssets('DAT')), { files: [], fallback: null });
});

test('fetchAssets：後端說素材服務沒回應（available false）是 asset-unavailable', async () => {
  const run = harness(async () => ok({ available: false, ...body('EFT', []) }));

  assert.deepEqual(plain(await run.api.fetchAssets('EFT')), { files: [], fallback: 'asset-unavailable' });
});

test('fetchAssets：沒 token、HTTP 錯誤、壞 JSON、回應不是物件與斷線都是 asset-unavailable', async () => {
  const failures = [
    [async () => ({ ok: false, status: 500, json: async () => ({}) }), {}],
    [async () => ({ ok: false, status: 401, json: async () => ({}) }), {}],
    [async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad JSON'); } }), {}],
    [async () => ok(null), {}],
    [async () => { throw new TypeError('offline'); }, {}],
    [undefined, { auth: false }],
  ];
  for (const [fetchImpl, options] of failures) {
    const run = harness(fetchImpl, options);
    assert.deepEqual(plain(await run.api.fetchAssets('DAT')), { files: [], fallback: 'asset-unavailable' });
    assert.equal(run.timers.size, 0);
  }
});

test('fetchAssets：逾時是 asset-timeout', async () => {
  const run = harness(() => new Promise(() => {}));

  const result = run.api.fetchAssets('DAT', { timeoutMs: 20 });
  await Promise.resolve();
  run.expire();

  assert.deepEqual(plain(await result), { files: [], fallback: 'asset-timeout' });
  assert.equal(run.timers.size, 0);
});

test('前端等素材清單比後端等素材服務久：素材服務沒回應時，前端拿到後端的空清單，而不是自己逾時', () => {
  const constant = (file, pattern) => {
    const match = fs.readFileSync(`${SITE_ROOT}/${file}`, 'utf8').match(pattern);
    assert.ok(match, `${file} 找不到 ${pattern}`);
    return Number(match[1]);
  };
  const frontendMs = constant('shared/api.js', /const ASSET_TIMEOUT_MS = (\d+);/);
  const backendMs = constant('backend/routers/assets.py', /^_TIMEOUT_SECONDS = ([\d.]+)$/m) * 1000;
  assert.ok(frontendMs > backendMs, `前端 ${frontendMs} 毫秒要大於後端 ${backendMs} 毫秒`);
});
