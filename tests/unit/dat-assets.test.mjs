import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

const scriptPath = path.join(SITE_ROOT, 'shared/dat-assets.js');
const trackerPath = path.join(SITE_ROOT, 'shared/assets-used.js');
const defaults = ['rabbit', 'cat', 'dog', 'bird'].map((name) => `assets/animals/${name}.webp`);

// assetFiles：替身 WebGameApi.fetchAssets（shared/api.js）；只測圖片載入的測試不給。
// 回傳陣列時當成查成功的清單（fallback null）；要模擬逾時等狀況就直接回 { files, fallback }。
function harness(assetFiles, extra = {}) {
  let nextTimer = 0;
  const timers = new Map();
  const images = [];
  class ControlledImage {
    constructor() { images.push(this); }
    emit(type) { this[`on${type}`]?.(); }
  }
  const context = vm.createContext({
    window: assetFiles ? { WebGameApi: { fetchAssets: async (game, options) => {
      const result = await assetFiles(game, options);
      return Array.isArray(result) ? { files: result, fallback: null } : result;
    } } } : {},
    URL, Image: ControlledImage,
    setTimeout(fn) { const id = ++nextTimer; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    ...extra,
  });
  // 缺少正式程式碼時，測試應因缺少 API 而失敗，不因檔案讀取錯誤而失敗。
  const source = fs.readFileSync(scriptPath, 'utf8');
  vm.runInContext(source, context, { filename: scriptPath });
  assert.ok(context.window.DatAssets, 'shared script must expose window.DatAssets');
  vm.runInContext(fs.readFileSync(trackerPath, 'utf8'), context, { filename: trackerPath });
  return {
    ...context.window.DatAssets, images, timers,
    createTracker: () => context.WebGameAssetsUsed.createTracker(),
    expire() { for (const fn of [...timers.values()]) fn(); },
  };
}

test('向共用的素材清單要這位玩家的 DAT 素材', async () => {
  const calls = [];
  const assets = harness(async (game, options) => {
    calls.push({ game, ...options });
    return ['https://assets.example/uploads/S007/DAT/cat.png', 'https://assets.example/uploads/S007/DAT/dog.png'];
  });
  assert.deepEqual(Array.from(await assets.fetchAnimals(2, assets.createTracker())), [
    'https://assets.example/uploads/S007/DAT/cat.png', 'https://assets.example/uploads/S007/DAT/dog.png',
  ]);
  assert.deepEqual(calls, [{ game: 'DAT', player: 2 }]);
});

test('無素材用內建動物，單張素材後面補內建動物；每次都是新的清單', async () => {
  const empty = harness(async () => []);
  const first = await empty.fetchAnimals(1, empty.createTracker());
  assert.deepEqual(Array.from(first), defaults);
  assert.notEqual(await empty.fetchAnimals(2, empty.createTracker()), first, '兩位玩家各自一份，改自己的不影響搭檔');

  const single = harness(async () => ['https://assets.example/custom.png']);
  assert.deepEqual(Array.from(await single.fetchAnimals(1, single.createTracker())), [
    'https://assets.example/custom.png', ...defaults,
  ]);
});

test('換圖成功用原網址，失敗與逾時用備援，並移除 timer 和 listener', async () => {
  for (const outcome of ['load', 'error', 'timeout']) {
    const assets = harness();
    const result = assets.setImage({}, 'https://cdn.example/animal.png', 'fallback.png');
    assert.equal(assets.images[0].src, 'https://cdn.example/animal.png');
    if (outcome === 'timeout') assets.expire();
    else assets.images[0].emit(outcome);
    assert.equal(await result, outcome === 'load' ? 'https://cdn.example/animal.png' : 'fallback.png');
    assert.equal(assets.timers.size, 0);
    assert.equal(assets.images[0].onload, null);
    assert.equal(assets.images[0].onerror, null);
    assets.images[0].emit('load');
  }
});

test('preload（先載下一張動物）載不到或逾時也會結束', async () => {
  for (const outcome of ['load', 'error', 'timeout']) {
    const assets = harness();
    const done = assets.preload('assets/animals/cat.webp');
    if (outcome === 'timeout') assets.expire();
    else assets.images[0].emit(outcome);
    await done;
    assert.equal(assets.timers.size, 0);
  }
});

test('setImage 套用預載結果，同一元素的新指派取消舊預載', async () => {
  const assets = harness();
  const element = { src: 'initial.png' };
  const first = assets.setImage(element, 'old.png');
  const oldLoad = assets.images[0].onload;
  const second = assets.setImage(element, 'new.png');
  assert.equal(assets.timers.size, 1);
  assert.equal(assets.images[0].onload, null);
  assert.equal(assets.images[0].onerror, null);
  assets.images[1].emit('load');
  assert.equal(await second, 'new.png');
  oldLoad();
  await first;
  assert.equal(element.src, 'new.png');
  assert.equal(assets.timers.size, 0);
});

test('setImage 的世代按元素獨立，圖片失敗只替換該元素', async () => {
  const assets = harness();
  const firstElement = { src: 'first.png' };
  const secondElement = { src: 'second.png' };
  const first = assets.setImage(firstElement, 'first-new.png', 'first-fallback.png');
  const second = assets.setImage(secondElement, 'second-new.png');
  assets.images[1].emit('load');
  assets.images[0].emit('error');
  assert.equal(await first, 'first-fallback.png');
  assert.equal(await second, 'second-new.png');
  assert.equal(firstElement.src, 'first-fallback.png');
  assert.equal(secondElement.src, 'second-new.png');
});

// R6：跨來源上傳圖要以 CORS 載入，命中遮罩才讀得到透明度；伺服器不給 CORS 時仍要顯示圖片。
function pageHarness() {
  return harness(undefined, {
    location: { origin: 'http://game.example' },
    document: { baseURI: 'http://game.example/DAT/single.html' },
  });
}

// 記錄 crossOrigin 與 src 的設定順序：crossOrigin 要先設，否則已用非 CORS 方式開始載入
function recordingElement() {
  const log = [];
  return {
    log,
    get crossOrigin() { return this._crossOrigin ?? null; },
    set crossOrigin(value) { log.push(['crossOrigin', value]); this._crossOrigin = value; },
    get src() { return this._src; },
    set src(value) { log.push(['src', value]); this._src = value; },
  };
}

test('跨來源圖片先設 crossOrigin=anonymous 再設 src，畫面元素用同樣的 CORS 模式（R6）', async () => {
  const assets = pageHarness();
  const element = recordingElement();
  const result = assets.setImage(element, 'https://assets.example/uploads/cat.png', 'fallback.png');
  assert.equal(assets.images.length, 1);
  assert.equal(assets.images[0].crossOrigin, 'anonymous');
  assets.images[0].emit('load');
  assert.equal(await result, 'https://assets.example/uploads/cat.png');
  assert.deepEqual(element.log, [['crossOrigin', 'anonymous'], ['src', 'https://assets.example/uploads/cat.png']]);
  assert.equal(assets.timers.size, 0);
});

test('同源圖片不設 crossOrigin，畫面元素原本的 crossOrigin 會拿掉（R6）', async () => {
  const assets = pageHarness();
  const element = recordingElement();
  element._crossOrigin = 'anonymous';
  const result = assets.setImage(element, 'assets/animals/dog.webp', 'fallback.png');
  assert.equal(assets.images[0].crossOrigin, undefined);
  assets.images[0].emit('load');
  assert.equal(await result, 'assets/animals/dog.webp');
  assert.deepEqual(element.log, [['crossOrigin', null], ['src', 'assets/animals/dog.webp']]);
});

test('CORS 載入失敗時改用一般載入仍顯示原圖，畫面元素不帶 crossOrigin（R6）', async () => {
  const assets = pageHarness();
  const element = recordingElement();
  const src = 'https://cdn.example/no-cors.png';
  const result = assets.setImage(element, src, 'fallback.png');
  assets.images[0].emit('error');
  assert.equal(assets.images.length, 2, '再試一次一般載入');
  assert.equal(assets.images[0].onload, null);
  assert.equal(assets.images[1].crossOrigin, undefined);
  assert.equal(assets.images[1].src, src);
  assets.images[1].emit('load');
  assert.equal(await result, src);
  assert.deepEqual(element.log, [['src', src]]);
  assert.equal(assets.timers.size, 0);
  // 之後同一張圖直接用一般載入，不再先失敗一次
  const again = assets.setImage(element, src, 'fallback.png');
  assert.equal(assets.images[2].crossOrigin, undefined);
  assets.images[2].emit('load');
  assert.equal(await again, src);
});

test('CORS 與一般載入都失敗才回備援圖，逾時仍有效（R6）', async () => {
  const assets = pageHarness();
  const failed = assets.setImage(recordingElement(), 'https://cdn.example/missing.png', 'fallback.png');
  assets.images[0].emit('error');
  assets.images[1].emit('error');
  assert.equal(await failed, 'fallback.png');
  assert.equal(assets.timers.size, 0);
  assert.equal(assets.images[1].onerror, null);

  const slow = assets.setImage(recordingElement(), 'https://cdn.example/slow.png', 'fallback.png');
  assets.expire();
  assert.equal(await slow, 'fallback.png');
  assert.equal(assets.images[2].onload, null);
});

// 素材紀錄（#154）：素材清單查不到的原因交給紀錄器；畫面上真的換上的圖才記。
const plain = (value) => JSON.parse(JSON.stringify(value));

test('素材清單逾時：回預設清單，紀錄器記下 asset-timeout', async () => {
  const assets = harness(async () => ({ files: [], fallback: 'asset-timeout' }));
  const tracker = assets.createTracker();

  assert.deepEqual(Array.from(await assets.fetchAnimals(1, tracker)), defaults);
  assert.equal(tracker.snapshot().fallback, 'asset-timeout');
});

test('素材清單查成功：紀錄器的 fallback 維持 null', async () => {
  const assets = harness(async () => ['https://assets.example/a.png', 'https://assets.example/b.png']);
  const tracker = assets.createTracker();

  assert.deepEqual(Array.from(await assets.fetchAnimals(1, tracker)), [
    'https://assets.example/a.png', 'https://assets.example/b.png',
  ]);
  assert.equal(tracker.snapshot().fallback, null);
});

test('trackImage：換上的圖記進 shown，上傳圖載不到時記進 failed', async () => {
  const assets = harness();
  const tracker = assets.createTracker();
  const element = { src: 'initial.png' };
  assets.trackImage(element, tracker);

  const loaded = assets.setImage(element, 'https://assets.example/uploads/cat.png', 'assets/animals/rabbit.webp');
  assets.images[0].emit('load');
  await loaded;
  const failed = assets.setImage(element, 'https://assets.example/uploads/dog.png', 'https://assets.example/uploads/cat.png');
  assets.images[1].emit('error');
  await failed;

  assert.deepEqual(plain(tracker.snapshot()), { shown: ['cat.png'], fallback: 'image-failed', failed: ['dog.png'] });
});

test('trackImage：被新指派取消的舊預載不記', async () => {
  const assets = harness();
  const tracker = assets.createTracker();
  const element = { src: 'initial.png' };
  assets.trackImage(element, tracker);

  const first = assets.setImage(element, 'assets/animals/cat.webp');
  const second = assets.setImage(element, 'assets/animals/dog.webp');
  assets.images[1].emit('load');
  await Promise.all([first, second]);

  assert.deepEqual(plain(tracker.snapshot()), { shown: ['builtin:dog.webp'], fallback: null });
});

test('沒有 trackImage 的元素照常換圖，不記任何東西', async () => {
  const assets = harness();
  const tracker = assets.createTracker();
  const element = { src: 'initial.png' };

  const loaded = assets.setImage(element, 'assets/animals/cat.webp');
  assets.images[0].emit('load');
  assert.equal(await loaded, 'assets/animals/cat.webp');
  assert.deepEqual(plain(tracker.snapshot()), { shown: [], fallback: null });
});
