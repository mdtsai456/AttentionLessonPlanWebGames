// 成績開局票（#147）：開局就用本人的登入拿這一局的票，送出與暫存的成績都帶著它。
// 後端只收帶本人這一局票的成績（backend/score_ticket.py）；共用假後端（tests/support/server.mjs）發票也驗票。
//
// 執行（根目錄）：npx playwright test --project=dccs ticket

import { PLAYER1, PLAYER2 } from '../support/helpers.mjs';
import { fakeTicket } from '../support/ticket.mjs';
import { pendingResults, reachBreak, setup, expect, test } from './helpers.mjs';

test('單人：開局就拿票，送出的成績帶自己這一局的票', async ({ page }) => {
  const { posts, tickets, pageErrors } = await setup(page, 'single');
  await reachBreak(page, 'single');
  await expect.poll(() => posts.length).toBe(1);
  const { submissionId } = posts[0].data;
  expect(tickets).toContainEqual({ token: PLAYER1.token, gameId: 'DCCS', submissionId });
  // 頁面載入時另外預拿幾局（#175）：都是本人、這款遊戲的票。
  expect(tickets.every((ticket) => ticket.token === PLAYER1.token && ticket.gameId === 'DCCS')).toBe(true);
  expect(posts[0].ticket).toBe(fakeTicket(PLAYER1, 'DCCS', submissionId));
  expect(pageErrors).toEqual([]);
});

test('雙人：兩位各用自己的登入拿票，各自的成績帶各自的票', async ({ page }) => {
  const { posts, tickets, pageErrors } = await setup(page, 'double');
  await reachBreak(page, 'double');
  await expect.poll(() => posts.length).toBe(2);
  for (const post of posts) {
    const player = post.data.caseId === PLAYER1.caseId ? PLAYER1 : PLAYER2;
    expect(post.ticket).toBe(fakeTicket(player, 'DCCS', post.data.submissionId));
  }
  expect([...new Set(tickets.map((ticket) => ticket.token))].sort()).toEqual([PLAYER1.token, PLAYER2.token].sort());
  expect(pageErrors).toEqual([]);
});

test('送失敗時，留在這台電腦的暫存也帶票', async ({ page }) => {
  const { posts, pageErrors } = await setup(page, 'single', { fail: true });
  await reachBreak(page, 'single');
  await expect.poll(() => posts.length).toBe(1);
  await expect.poll(async () => (await pendingResults(page)).length).toBe(1);
  const [pending] = await pendingResults(page);
  expect(pending.ticket).toBe(fakeTicket(PLAYER1, 'DCCS', pending.data.submissionId));
  expect(pageErrors).toEqual([]);
});
