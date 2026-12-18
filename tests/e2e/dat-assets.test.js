import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStaticServer, launchBrowser, openGame, ASSET_HOST as assetHost } from './helpers.js';

const files = ['/uploads/initial.png', '/uploads/evolved.png'];

async function expectAnimal(session, game, expectedPath = '/assets/animals/rabbit.png') {
  await session.driver.waitFor((expectedPath) => [...document.querySelectorAll('#animal-image, [data-ui="animal-image"]')]
    // 換圖的淡入是 CSS transition（真實時間，不受假時鐘控制）；跨來源圖失敗時會先試 CORS 再試一般載入，
    // 回退較晚完成，要等淡入結束才檢查透明度。
    .every((img) => img.complete && img.naturalWidth > 0 && img.src.endsWith(expectedPath)
      && getComputedStyle(img).opacity === '1'),
  '有效動物圖片載入', { maxMs: 15000, arg: expectedPath });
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
