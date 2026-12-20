/* global saveGameDataToBackend, startGame, updateAnimalImage -- DAT_single.js 的頂層函式，在 page.evaluate 裡讀 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStaticServer, launchBrowser, openGame, ASSET_HOST as assetHost } from './helpers.js';

const files = ['/uploads/initial.png', '/uploads/evolved.png'];

async function expectAnimal(session, game, expectedPath = '/assets/animals/rabbit.png') {
  await session.driver.waitFor((expectedPath) => [...document.querySelectorAll('#animal-image, [data-ui="animal-image"]')]
    .every((img) => img.complete && img.naturalWidth > 0 && img.src.endsWith(expectedPath)),
  '有效動物圖片載入', { maxMs: 15000, arg: expectedPath });
  // 換圖的淡入是 0.2 秒的 CSS transition（真實時間，不受假時鐘控制）；跨來源圖失敗時會先試 CORS 再試一般載入，
  // 回退較晚完成。用真實時間等淡入結束：放在上面的 waitFor 裡，假時鐘的步數可能在淡入結束前就用完。
  await session.page.waitForFunction(() => [...document.querySelectorAll('#animal-image, [data-ui="animal-image"]')]
    .every((img) => getComputedStyle(img).opacity === '1'), null, { timeout: 5000 });
  const images = await session.page.locator('#animal-image, [data-ui="animal-image"]').evaluateAll((list) => list.map((img) => ({
    width: img.naturalWidth, visibility: getComputedStyle(img).visibility,
    opacity: getComputedStyle(img).opacity,
  })));
  assert.equal(images.length, game === 'double' ? 2 : 1);
  for (const image of images) {
    assert.ok(image.width > 0);
    assert.equal(image.visibility, 'visible');
    assert.equal(image.opacity, '1');
  }
  assert.deepEqual(session.errors.filter((error) => error.startsWith('pageerror:')), []);
}

describe('DAT 素材錯誤回退', () => {
  let server;
  let browser;
  before(async () => { server = await startStaticServer(); browser = await launchBrowser(); });
  after(async () => { await browser?.close(); await server?.close(); });

  test('single：重玩取消舊變身後，舊 Promise 不會恢復新動畫的樣式', async () => {
    const session = await openGame(browser, server.origin, {
      game: 'single', assetFiles: [...files, '/uploads/second-hung.png'],
      routeOverride: async ({ url }) => url === `${assetHost}${files[1]}` || url.endsWith('/uploads/second-hung.png'),
    });
    try {
      const opacity = await session.page.evaluate(async () => {
        updateAnimalImage(1);
        startGame();
        updateAnimalImage(2);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        return document.querySelector('#animal-image').style.opacity;
      });
      assert.equal(opacity, '0.2', '新的變身仍在預載，舊 Promise 不應提前恢復 opacity');
    } finally { await session.context.close(); }
  });

  test('single：用自己的登入向後端要素材，畫面上是學生的圖', async () => {
    const session = await openGame(browser, server.origin, {
      game: 'single', assetFiles: (token) => (token === 'student-S03' ? ['/uploads/S003/DAT/mine.png'] : []),
    });
    try {
      await expectAnimal(session, 'single', '/uploads/S003/DAT/mine.png');
      assert.deepEqual([...new Set(session.assetRequests)], ['student-S03']);
    } finally { await session.context.close(); }
  });

  test('double：兩位玩家各用自己的登入要素材，畫面上是各自的圖', async () => {
    const perPlayer = { 'student-S01': ['/uploads/p1.png'], 'student-S02': ['/uploads/p2.png'] };
    const session = await openGame(browser, server.origin, { game: 'double', assetFiles: (token) => perPlayer[token] || [] });
    try {
      await session.driver.waitFor((expected) => ['.player-1', '.player-2'].every((player, index) => {
        const img = document.querySelector(`${player} [data-ui="animal-image"]`);
        return img && img.complete && img.naturalWidth > 0 && img.src === expected[index];
      }), '兩位玩家各自的動物圖片', { maxMs: 15000, arg: [`${assetHost}/uploads/p1.png`, `${assetHost}/uploads/p2.png`] });
      assert.deepEqual([...new Set(session.assetRequests)].sort(), ['student-S01', 'student-S02']);
    } finally { await session.context.close(); }
  });

  for (const game of ['single', 'double']) {
    for (const failure of ['api-hung', 'api-error', 'api-invalidjson', 'initial404', 'image-hung']) {
      test(`${game}：${failure} 後顯示有效備援圖片並可作答`, async () => {
        const session = await openGame(browser, server.origin, {
          game, assetFiles: files,
          routeOverride: async ({ route, url }) => {
            if (new URL(url).pathname === '/api/assets/me') {
              if (failure === 'api-hung') return true;
              if (failure === 'api-error' || failure === 'api-invalidjson') {
                await route.fulfill({ status: failure === 'api-error' ? 503 : 200,
                  contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
                  body: failure === 'api-error' ? '{}' : '{bad JSON' });
                return true;
              }
            }
            if (url === `${assetHost}${files[0]}`) {
              if (failure === 'image-hung') return true;
              if (failure === 'initial404') {
                await route.fulfill({ status: 404, body: '' });
                return true;
              }
            }
            return false;
          },
        });
        try {
          await expectAnimal(session, game);
          const results = await session.driver.playQuestion(...Array(game === 'double' ? 2 : 1).fill('correct'));
          for (const result of results) assert.match(result.message, /＋1 分/);
        } finally { await session.context.close(); }
      });
    }

    test(`${game}：變身圖片 404 後回退有效備援圖片`, async () => {
      const session = await openGame(browser, server.origin, {
        game, assetFiles: files,
        routeOverride: async ({ route, url }) => {
          if (url !== `${assetHost}${files[1]}`) return false;
          await route.fulfill({ status: 404, body: '' });
          return true;
        },
      });
      try {
        for (let i = 0; i < 5; i++) {
          await session.driver.playQuestion(...Array(game === 'double' ? 2 : 1).fill('correct'));
        }
        // 單人、雙人一致：變身圖失敗保留目前顯示的第一張，不退回兔子（#21）
        await expectAnimal(session, game, files[0]);
      } finally { await session.context.close(); }
    });
  }
});

// 素材紀錄（#154）：成績的 data.assets 記下這一局看到的動物圖與改用內建的原因。
async function waitForPost(session, caseId) {
  for (let i = 0; i < 300; i++) {
    const post = session.sessionPosts.filter((p) => p.data.caseId === caseId).at(-1);
    if (post) return post;
    await session.driver.tick(100);
  }
  throw new Error(`等待 ${caseId} 的成績逾時`);
}

// 單人直接存一次檔（不必打到中場），只看成績本文帶的 assets。
async function saveNow(session) {
  await session.page.evaluate(() => {
    saveGameDataToBackend({
      stage: 1, score: 1, wrong: 0, accuracy: 1, duration: 1000, levelAccuracy: '1',
      avgReactionMs: 500, questionCount: 1, aimRatio: 1, focusMs: 1000,
    });
  });
  return (await waitForPost(session, 'S03')).data.assets;
}

describe('DAT 成績記下看到的素材圖（#154）', () => {
  let server;
  let browser;
  before(async () => { server = await startStaticServer(); browser = await launchBrowser(); });
  after(async () => { await browser?.close(); await server?.close(); });

  test('single：打到中場，第 3 關成績帶看過的兩張上傳圖', async () => {
    const session = await openGame(browser, server.origin, { game: 'single', assetFiles: files });
    try {
      for (let i = 0; i < 18; i++) await session.driver.playQuestion('correct');
      const post = await waitForPost(session, 'S03');
      assert.equal(post.data.stats.find((stat) => stat.apiname === 'DAT_stage').value, 3);
      assert.deepEqual(post.data.assets, { shown: ['initial.png', 'evolved.png'], fallback: null });
    } finally { await session.context.close(); }
  });

  test('double：兩位玩家的成績各自只有自己的圖', async () => {
    const perPlayer = {
      'student-S01': ['/uploads/p1-a.png', '/uploads/p1-b.png'],
      'student-S02': ['/uploads/p2-a.png'],
    };
    const session = await openGame(browser, server.origin, { game: 'double', assetFiles: (token) => perPlayer[token] || [] });
    try {
      for (let i = 0; i < 18; i++) await session.driver.playQuestion('correct', 'correct');
      const p1 = (await waitForPost(session, 'S01')).data.assets;
      const p2 = (await waitForPost(session, 'S02')).data.assets;
      assert.deepEqual(p1, { shown: ['p1-a.png', 'p1-b.png'], fallback: null });
      assert.equal(p2.fallback, null);
      assert.equal(p2.shown[0], 'p2-a.png');
      assert.ok(p2.shown.length > 1, '第二位玩家有升級');
      assert.ok(p2.shown.slice(1).every((name) => name.startsWith('builtin:')), JSON.stringify(p2.shown));
    } finally { await session.context.close(); }
  });

  test('single：素材清單逾時，記 asset-timeout 與內建兔子', async () => {
    const session = await openGame(browser, server.origin, {
      game: 'single', assetFiles: files,
      routeOverride: async ({ url }) => new URL(url).pathname === '/api/assets/me',
    });
    try {
      assert.deepEqual(await saveNow(session), { shown: ['builtin:rabbit.png'], fallback: 'asset-timeout' });
    } finally { await session.context.close(); }
  });

  test('single：第一張上傳圖 404，記 image-failed 與那張圖', async () => {
    const session = await openGame(browser, server.origin, {
      game: 'single', assetFiles: files,
      routeOverride: async ({ route, url }) => {
        if (url !== `${assetHost}${files[0]}`) return false;
        await route.fulfill({ status: 404, body: '' });
        return true;
      },
    });
    try {
      assert.deepEqual(await saveNow(session), {
        shown: ['builtin:rabbit.png'], fallback: 'image-failed', failed: ['initial.png'],
      });
    } finally { await session.context.close(); }
  });
});
