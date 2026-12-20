import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startStaticServer, launchBrowser, openGame, pendingScores } from './helpers.js';

async function waitNotice(session, predicate) {
  for (let i = 0; i < 200; i++) {
    if (await session.page.evaluate(predicate)) return;
    await session.page.clock.runFor(100);
  }
  throw new Error('等待中場存檔狀態逾時');
}

for (const game of ['single', 'double']) {
  test(`${game}：中場自動送第 3 關失敗時留在這台電腦，按返回大廳用同一筆重送、不重送伙伴成績`, async () => {
    const server = await startStaticServer();
    const browser = await launchBrowser();
    let session;
    try {
      session = await openGame(browser, server.origin, {
        game,
        routeOverride: async ({ route, request, url, sessionPosts }) => {
          if (request.method() !== 'POST' || !url.endsWith('/api/sessions')) return false;
          const id = request.postDataJSON().data.caseId;
          const count = sessionPosts.filter((post) => post.data.caseId === id).length;
          const failed = id === (game === 'single' ? 'S03' : 'S01') && count === 1;
          await route.fulfill({ status: failed ? 500 : 201, contentType: 'application/json',
            headers: { 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify(failed ? { detail: '測試失敗' } : { sessionId: 'checkpoint-test' }) });
          return true;
        },
      });
      for (let i = 0; i < 18; i++) await session.driver.playQuestion('correct', 'correct');
      await waitNotice(session, () => {
        const panel = document.querySelector('#mid-break, #stage-clear-modal');
        return panel && !panel.hidden;
      });
      // 到中場就自動送第 3 關；第一次失敗，成績留在這台電腦，還留在遊戲頁（中場不提示，按返回大廳時才問）。
      await waitNotice(session, () => Object.keys(localStorage).filter((key) => key.startsWith('webgame_pending_')).length === 1
        && !Object.keys(localStorage).some((key) => key.startsWith('webgame_sending_')));
      assert.equal((await pendingScores(session.page))[0].data.caseId, game === 'single' ? 'S03' : 'S01');
      assert.ok(session.page.url().includes(`DAT_${game}.html`));
      assert.equal(session.sessionPosts.length, game === 'single' ? 1 : 2);
      const original = structuredClone(session.sessionPosts.find((post) => post.data.caseId === (game === 'single' ? 'S03' : 'S01')));
      for (const post of session.sessionPosts) {
        assert.equal(post.data.stats.find((stat) => stat.apiname === 'DAT_stage').value, 3);
        assert.equal(post.data.stats.find((stat) => stat.apiname === 'DAT_levelAccuracy').value, '1,1,1');
      }
      // 返回大廳時用原本那一筆重送，成功後才回大廳；已存好的伙伴不重送。
      const count = session.sessionPosts.length;
      const lobby = game === 'single' ? '#btn-lobby' : '#mid-lobby';
      await session.page.locator(lobby).click();
      await session.page.waitForURL('**/Select/index.html');
      assert.equal(session.sessionPosts.length, count + 1);
      assert.deepEqual(session.sessionPosts.at(-1), original, '重送保存原始時間、成績與 submissionId');
      assert.deepEqual(session.dialogs, [], '回大廳不可跳出瀏覽器的離開詢問');
    } finally {
      await session?.context.close();
      await browser.close();
      await server.close();
    }
  });
}
