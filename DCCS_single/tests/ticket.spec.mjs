// 成績開局票（#147）：開局就用本人的登入拿這一局的票，送出與暫存的成績都帶著它。
// 後端只收帶本人這一局票的成績（backend/score_ticket.py）；這裡的假後端只發票，比對交給測試。
//
// 執行：cd DCCS_single/tests && npx playwright test ticket

import { test, expect } from '@playwright/test';
import { pendingResults, reachBreak, setup } from './helpers.mjs';

test('單人：開局就拿票，送出的成績帶自己這一局的票', async ({ page }) => {
  const { posts, tickets, pageErrors } = await setup(page, 'single');
  await reachBreak(page, 'single');
  await expect.poll(() => posts.length).toBe(1);
  const { submissionId } = posts[0].data;
  expect(tickets).toContainEqual({ token: 'token-1', gameId: 'DCCS', submissionId });
  // 頁面載入時另外預拿幾局（#175）：都是本人、這款遊戲的票。
  expect(tickets.every((ticket) => ticket.token === 'token-1' && ticket.gameId === 'DCCS')).toBe(true);
  expect(posts[0].ticket).toBe(`test-ticket|token-1|${submissionId}`);
  expect(pageErrors).toEqual([]);
});

test('雙人：兩位各用自己的登入拿票，各自的成績帶各自的票', async ({ page }) => {
  const { posts, tickets, pageErrors } = await setup(page, 'double');
  await reachBreak(page, 'double');
  await expect.poll(() => posts.length).toBe(2);
  for (const post of posts) {
    const token = post.data.caseId === 'T01' ? 'token-1' : 'token-2';
    expect(post.ticket).toBe(`test-ticket|${token}|${post.data.submissionId}`);
  }
  expect([...new Set(tickets.map((ticket) => ticket.token))].sort()).toEqual(['token-1', 'token-2']);
  expect(pageErrors).toEqual([]);
});

test('送失敗時，留在這台電腦的暫存也帶票', async ({ page }) => {
  const { posts, pageErrors } = await setup(page, 'single', { fail: true });
  await reachBreak(page, 'single');
  await expect.poll(() => posts.length).toBe(1);
  await expect.poll(async () => (await pendingResults(page)).length).toBe(1);
  const [pending] = await pendingResults(page);
  expect(pending.ticket).toBe(`test-ticket|token-1|${pending.data.submissionId}`);
  expect(pageErrors).toEqual([]);
});
