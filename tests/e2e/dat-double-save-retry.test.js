// 雙人版：六關最終成績只有一位第一次送出失敗，「離開」與「返回遊戲大廳」都先重送那一位，存好才回選遊戲頁（#11）。
// 已存好的那一位不重送（shared/score-outbox.js 記得同一局送過哪一關）。
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStaticServer, launchBrowser, openGame, pendingScores, waitPosts } from './helpers.js';

const stageOf = (post) => post.data.stats.find((stat) => stat.apiname === 'DAT_stage').value;

describe('雙人版最終存檔失敗後離開', () => {
  let server;
  let browser;
  before(async () => { server = await startStaticServer(); browser = await launchBrowser(); });
  after(async () => { await browser?.close(); await server?.close(); });

  for (const exit of ['leave-btn', 'back-home']) {
    test(`P1 第一次送出 500 → 按 ${exit} 只重送 P1、存好才回選遊戲頁`, async () => {
      const session = await openGame(browser, server.origin, {
        game: 'double',
        routeOverride: async ({ route, request, url, sessionPosts }) => {
          if (request.method() !== 'POST' || !new URL(url).pathname.endsWith('/api/sessions')) return false;
          // 只讓 P1 第一次送的第 6 關最終成績失敗（中場先送的第 3 關照常成功）。
          const body = request.postDataJSON();
          const id = body.data.caseId;
          const count = sessionPosts.filter((post) => post.data.caseId === id && stageOf(post) === 6).length;
          const failed = id === 'S01' && stageOf(body) === 6 && count === 1;
          await route.fulfill({
            status: failed ? 500 : 201, contentType: 'application/json',
            headers: { 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify(failed ? { detail: '測試失敗' } : { sessionId: 'retry-test' }),
          });
          return true;
        },
      });
      try {
        for (let i = 0; i < 36; i++) await session.driver.playQuestion('correct', 'correct');
        // 中場兩筆第 3 關 + 兩筆第 6 關；P1 的第 6 關沒存好，留在這台電腦。
        await waitPosts(session, 4);
        await session.driver.waitFor(() => Object.keys(localStorage).filter((key) => key.startsWith('webgame_pending_')).length === 1, 'P1 的第 6 關留在這台電腦');
        const [kept] = await pendingScores(session.page);
        assert.equal(kept.data.caseId, 'S01');
        assert.equal(stageOf(kept), 6);
        const target = exit === 'leave-btn' ? '#leave-btn' : '.player-1 [data-ui="back-home"]';
        await session.page.locator(target).click();
        await session.page.waitForURL('**/Select/index.html', { timeout: 5000 });
        assert.equal(session.sessionPosts.length, 5, '只重送 P1 那一筆，已存好的 P2 不重送');
        const resent = session.sessionPosts.at(-1);
        assert.equal(resent.data.caseId, 'S01');
        assert.deepEqual(resent, session.sessionPosts.find((post) => post.data.caseId === 'S01' && stageOf(post) === 6), '重送同一筆');
        // 六關已打完：不再確認，也不可跳出瀏覽器的離開詢問
        assert.deepEqual(session.dialogs, []);
      } finally { await session.context.close(); }
    });
  }
});
