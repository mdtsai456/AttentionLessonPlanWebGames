// 第 3 關後中場休息畫面的 E2E 測試，涵蓋單人與雙人模式。
//
// 執行：cd DCCS/tests && npm install && npx playwright test
// 預設使用 ?sessionSeconds=60，將每關縮短為 10 秒。DCCS_FULL_LENGTH=1 時，每關使用正式長度 60 秒。
// 測試攔截所有成績 POST 請求，不連線至正式後端。

import { test, expect } from '@playwright/test';
import {
  FULL_SESSION_LEVELS,
  FULL_SESSION_STAGE,
  LEVEL_TIMEOUT,
  drive,
  reachBreak,
  saveFailedDialog,
  recordNativeDialogs,
  screenshotPath,
  setup,
  stat,
  TRACK_MODULE_URL,
  unloadGuardActive,
} from './helpers.mjs';
// 觀察既有的 Track 實例，保留題目、計時與判定。透過鍵盤事件作答。
async function observeTracks(page, mode) {
  await page.evaluate(async (url) => {
    const { Track } = await import(url);
    const render = Track.prototype.render;
    window.testTracks = new Set();
    window.getTestTracks = () => [...window.testTracks].sort((a, b) =>
      a._ctx.canvas.closest('.game-root').id.localeCompare(b._ctx.canvas.closest('.game-root').id));
    Track.prototype.render = function (...args) {
      window.testTracks.add(this);
      return render.apply(this, args);
    };
  }, TRACK_MODULE_URL);
  await expect.poll(() => page.evaluate(() => window.testTracks.size))
    .toBe(mode === 'double' ? 2 : 1);

  const elapsed = await page.evaluate(() => window.getTestTracks().map((t) => t.elapsed));
  await page.waitForTimeout(750);
  expect(await page.evaluate(() => window.getTestTracks().map((t) => t.elapsed))).toEqual(elapsed);
}

async function assertPlayable(page, mode) {
  const before = await page.evaluate(() => window.getTestTracks().map((t) => ({
    shape: t._shapePressCount, object: t._objectPressCount, trial: t._currentTrialIndex,
  })));

  await page.keyboard.press('KeyA');
  await page.keyboard.press('KeyD');
  await expect.poll(() => page.evaluate(() => {
    const t = window.getTestTracks()[0];
    return [t._shapePressCount, t._objectPressCount];
  })).toEqual([before[0].shape + 1, before[0].object + 1]);

  if (mode === 'double') {
    // 玩家 1 的 A/D 不應控制到玩家 2。
    expect(await page.evaluate(() => {
      const t = window.getTestTracks()[1];
      return [t._shapePressCount, t._objectPressCount];
    })).toEqual([before[1].shape, before[1].object]);
  }

  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  const count = mode === 'double' ? 1 : 2;
  await expect.poll(() => page.evaluate(() => window.getTestTracks().map((t) =>
    [t._shapePressCount, t._objectPressCount]
  ))).toEqual(before.map((t) => [t.shape + count, t.object + count]));

  // 輪盤完成轉動後，本題的鍵盤操作會記錄於第 4 關成績。
  await expect.poll(() => page.evaluate((trials) => window.getTestTracks().every((t, i) =>
    t.stats.rows().filter((row) => row.level === 4 && row.trialIndex === trials[i]
      && row.slotsRotated > 0 && Number.isFinite(row.firstInputMs)).length === 2
  ), before.map((t) => t.trial)), { timeout: 10_000 }).toBe(true);
  await page.screenshot({ path: screenshotPath(`dccs-${mode}-verified-play`) });
}

function anyVisible(page, selector) {
  return page.evaluate(
    (selector) => [...document.querySelectorAll(selector)].some((el) => el.checkVisibility()),
    selector
  );
}

test.describe('雙人版 第 3 關後中場休息', () => {
  test('點「繼續遊玩」：共用遮罩關閉、第 4 關正常進行、離開保護恢復', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'double');
    await reachBreak(page, 'double');

    await expect(page.locator('#shared-break')).toBeVisible();
    await expect(page.locator('#shared-break')).toContainText('已完成一半的遊玩進度');
    await observeTracks(page, 'double');

    await page.locator('#shared-break-continue').click();

    await expect(page.locator('#shared-overlay')).toBeHidden({ timeout: 2000 });
    expect(await anyVisible(page, '.game-root [data-break]')).toBe(false);
    expect(await unloadGuardActive(page)).toBe(true);
    await assertPlayable(page, 'double');

    // 第 4 關正在進行時，時間結束後會顯示「第 4 關結束」。
    await drive(page, 'double', 'level4-clear', LEVEL_TIMEOUT);
    // 只有到中場時兩位玩家各先送的一筆第 3 關。
    expect(posts.map((p) => stat(p, 'stage'))).toEqual([3, 3]);
    expect(pageErrors).toEqual([]);
  });

  test('空白鍵選繼續：結果和點擊相同', async ({ page }) => {
    const { pageErrors } = await setup(page, 'double');
    await reachBreak(page, 'double');

    // 進入畫面時，若空白鍵已按住，須先放開再按。此處使用一次新的按鍵事件。
    await page.keyboard.press('Space');

    await expect(page.locator('#shared-overlay')).toBeHidden({ timeout: 2000 });
    expect(await unloadGuardActive(page)).toBe(true);
    await drive(page, 'double', 'level4-clear', LEVEL_TIMEOUT);
    expect(pageErrors).toEqual([]);
  });

  test('選「繼續遊玩」後打完全場：兩位玩家都送出全場成績並回到大廳', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'double');
    await reachBreak(page, 'double');
    await page.locator('#shared-break-continue').click();
    await expect(page.locator('#shared-overlay')).toBeHidden({ timeout: 2000 });

    // 若遊戲結束時未解除離開保護，導頁會跳出瀏覽器的離開詢問。
    const dialogs = recordNativeDialogs(page);

    await drive(page, 'double', 'session-end', 3 * LEVEL_TIMEOUT + 15_000);
    await page.waitForURL(/\/Select\/index\.html/);

    expect(dialogs).toEqual([]);
    // 中場各先送一筆第 3 關，打完再各送一筆全場成績（同一個 submissionId，後端更新同一列）。
    expect(posts).toHaveLength(4);
    const midway = posts.filter((p) => stat(p, 'stage') === 3);
    const finals = posts.filter((p) => stat(p, 'stage') === FULL_SESSION_STAGE);
    expect(midway).toHaveLength(2);
    expect(finals.map((p) => p.data.caseId).sort()).toEqual(['T01', 'T02']);
    for (const payload of finals) {
      expect(payload.data.mode).toBe('double');
      expect(stat(payload, 'levelsPlayed')).toBe(FULL_SESSION_LEVELS);
      const own = midway.find((p) => p.data.caseId === payload.data.caseId);
      expect(payload.data.submissionId).toBe(own.data.submissionId);
    }
    // 兩位共用這一局的 submissionId，後端用它推導 pair_id；前端不送 pairId（#196）。
    expect(finals[0].data.submissionId).toBe(finals[1].data.submissionId);
    expect(finals[0].data.pairId).toBeUndefined();
    expect(pageErrors).toEqual([]);
  });

  test('點「返回遊戲大廳」：立即顯示送出中畫面、連點只送一次、送完回大廳', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'double', { delayMs: 3000 });
    await reachBreak(page, 'double');
    // 中場「返回遊戲大廳」是明確的選擇：不再問要不要離開，也不能跳出瀏覽器的離開詢問。
    const dialogs = recordNativeDialogs(page);

    const lobby = page.locator('#shared-break-lobby');
    const box = await lobby.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.click(x, y);
    await page.mouse.click(x, y);
    await page.mouse.click(x, y);

    const loading = page.locator('#shared-loading');
    await expect(loading).toBeVisible();
    await expect(loading.locator('h1')).toHaveText('正在送出成績…');
    await expect(loading.locator('p')).toHaveText('完成後會自動返回遊戲大廳');
    await expect(page.locator('#shared-break')).toBeHidden();
    await page.screenshot({ path: screenshotPath('dccs-double-verified-submitting') });

    // 送出中按空白鍵不應有任何作用。
    await page.keyboard.press('Space');
    await expect(loading).toBeVisible();

    await page.waitForURL(/\/Select\/index\.html/, { timeout: 15_000 });

    expect(dialogs).toEqual([]);
    expect(posts).toHaveLength(2);
    expect(posts.map((p) => p.data.caseId).sort()).toEqual(['T01', 'T02']);
    for (const payload of posts) {
      expect(payload.data.mode).toBe('double');
      expect(stat(payload, 'stage')).toBe(3);
      // 成績不應包含第 4 關的題目。
      expect(stat(payload, 'levelsPlayed')).toBe('1,2,3');
    }
    expect(pageErrors).toEqual([]);
  });

  test('返回大廳但後端失敗：提示成績還沒存好，先離開時成績暫存在本機', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'double', { fail: true });
    await reachBreak(page, 'double');

    await page.locator('#shared-break-lobby').click();
    // 中場自動送的兩筆失敗後，返回大廳再存一次（同一個 submissionId 重送），仍失敗就提示（和另外四款遊戲一樣）。
    await expect(saveFailedDialog(page)).toContainText('可能是網路不穩');
    // 選遊戲頁載入時會替登入的學生補送，要在離開這頁之前數。
    expect(posts).toHaveLength(4);
    await saveFailedDialog(page).getByRole('button', { name: '先離開，之後補送', exact: true }).click();
    await page.waitForURL(/\/Select\/index\.html/, { timeout: 15_000 });

    const pendingKeys = await page.evaluate(() =>
      Object.keys(localStorage).filter((key) => key.startsWith('webgame_pending_'))
    );
    expect(pendingKeys).toHaveLength(2);
    expect(pageErrors).toEqual([]);
  });

  test('後端一直不回應：10 秒後提示成績還沒存好，先離開時暫存兩筆成績', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'double', { hang: true });
    await reachBreak(page, 'double');
    await page.locator('#shared-break-lobby').click();
    await expect(page.locator('#shared-loading')).toBeVisible();
    // 中場自動送的兩筆還在等（同一關正在送就等那一次，不另送）；逾時用原生計時器。
    await expect(saveFailedDialog(page)).toBeVisible({ timeout: 20_000 });
    // 選遊戲頁載入時會替登入的學生補送，要在離開這頁之前數。
    expect(posts).toHaveLength(2);
    await saveFailedDialog(page).getByRole('button', { name: '先離開，之後補送', exact: true }).click();
    await page.waitForURL(/\/Select\/index\.html/, { timeout: 15_000 });
    const pending = await page.evaluate(() => Object.keys(localStorage)
      .filter((key) => key.startsWith('webgame_pending_'))
      .map((key) => JSON.parse(localStorage.getItem(key))));
    expect(pending.map((p) => p.data.caseId).sort()).toEqual(['T01', 'T02']);
    expect(pending.every((p) => p.data.mode === 'double' && stat(p, 'stage') === 3)).toBe(true);
    expect(pageErrors).toEqual([]);
  });
});

test.describe('單人版 第 3 關後中場休息（回歸）', () => {
  test('點「繼續遊玩」：第 4 關正常進行、離開保護恢復', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'single');
    await reachBreak(page, 'single');
    await observeTracks(page, 'single');

    await page.locator('[data-break="continue"]').click();

    await expect.poll(() => anyVisible(page, '[data-break]'), { timeout: 2000 }).toBe(false);
    expect(await unloadGuardActive(page)).toBe(true);
    await assertPlayable(page, 'single');
    await drive(page, 'single', 'level4-clear', LEVEL_TIMEOUT);
    // 只有到中場時先送的一筆第 3 關。
    expect(posts.map((p) => stat(p, 'stage'))).toEqual([3]);
    expect(pageErrors).toEqual([]);
  });

  test('空白鍵選繼續（按鈕預設聚焦在「繼續遊玩」）', async ({ page }) => {
    const { pageErrors } = await setup(page, 'single');
    await reachBreak(page, 'single');

    await page.keyboard.press('Space');

    await expect.poll(() => anyVisible(page, '[data-break]'), { timeout: 2000 }).toBe(false);
    expect(await unloadGuardActive(page)).toBe(true);
    await drive(page, 'single', 'level4-clear', LEVEL_TIMEOUT);
    expect(pageErrors).toEqual([]);
  });

  test('選「繼續遊玩」後打完全場：送出全場成績並回到大廳', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'single');
    await reachBreak(page, 'single');
    await page.locator('[data-break="continue"]').click();

    const dialogs = recordNativeDialogs(page);

    await drive(page, 'single', 'session-end', 3 * LEVEL_TIMEOUT + 15_000);
    await page.waitForURL(/\/Select\/index\.html/);

    expect(dialogs).toEqual([]);
    // 中場先送第 3 關，打完再用同一個 submissionId 送全場成績。
    expect(posts.map((p) => stat(p, 'stage'))).toEqual([3, FULL_SESSION_STAGE]);
    expect(posts[1].data.submissionId).toBe(posts[0].data.submissionId);
    expect(posts[1].data.mode).toBe('single');
    expect(stat(posts[1], 'levelsPlayed')).toBe(FULL_SESSION_LEVELS);
    expect(pageErrors).toEqual([]);
  });

  test('點「返回遊戲大廳」：送出 3 關成績並回到大廳', async ({ page }) => {
    const { posts, pageErrors } = await setup(page, 'single');
    await reachBreak(page, 'single');
    const dialogs = recordNativeDialogs(page);

    await page.locator('[data-break="lobby"]').click();
    await page.waitForURL(/\/Select\/index\.html/, { timeout: 15_000 });

    expect(dialogs).toEqual([]);
    expect(posts).toHaveLength(1);
    expect(stat(posts[0], 'stage')).toBe(3);
    expect(stat(posts[0], 'levelsPlayed')).toBe('1,2,3');
    expect(pageErrors).toEqual([]);
  });
});
