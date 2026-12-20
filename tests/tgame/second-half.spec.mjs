// 勇闖迷宮：同一個課次已完成前半時從第 4 關開始。
// 測試名稱開頭的 round／images／viewport／flow／leave／second-half 可用 -g 篩選，例如 npx playwright test --project=tgame -g viewport。
import assert from 'node:assert/strict';
import { test, until, UUID_V4, STUDENT, DOUBLE, firstHalfRecord } from './helpers.mjs';
// 後半（第 4～6 關）：同一個課次已完成前半的學生，下次進來直接從第 4 關開始。
{
  // 第 1 位玩家（STUDENT）登入的課次是 3，雙人第 2 位是 1：紀錄要記在各自的課次。
  const P1 = STUDENT.student1_key, P2 = DOUBLE.student2_key;
  const firstHalf = (mode, key = P1) => firstHalfRecord('TGame', { mode, day: key === P1 ? Number(STUDENT.student1_day) : Number(DOUBLE.student2_day) });
  const reportOf = game => game === 'TGame_single'
    ? { [P1]: [firstHalf('single')] }
    : { [P1]: [firstHalf('double')], [P2]: [firstHalf('double', P2)] };
  const stat = (save, name) => save.data.stats.find(x => x.apiname === name).value;
  const confirmBox = t => t.page.getByRole('dialog', { name: '確定要離開嗎？' });
  const playSecondHalf = async t => { for (let level = 4; level <= 6; level++) { await t.answer(); await t.advance(60100); if (level < 6) { await t.page.click('.shared-stage-clear-btn'); await t.ready(); } } };
  for (const game of ['TGame_single', 'TGame_double']) {
    const saveCount = game === 'TGame_single' ? 1 : 2;
    test(`second-half ${game} 前半已完成：直接從第 4 關開始，沒有中場畫面`, async ({ gamePage }) => {
      const t = await gamePage(game, { report: reportOf(game) }); try {
        await t.ready(); const s = await t.snapshot();
        assert.equal(s.level, 4); assert.ok(s.players.every(p => p.score === 0 && p.answers.length === 0));
        const hud = await t.page.evaluate(() => document.body.innerText);
        assert.match(hud, /4 \/ 6/, '關卡顯示第 4 關');
        assert.equal(await t.page.locator(game === 'TGame_single' ? '#stage-clear-modal' : '#mid-break').isHidden(), true);
        assert.deepEqual(t.saves, [], '進場不得送任何成績');
      } finally { await t.close(); }
    });
    test(`second-half ${game} 打完第 6 關只送一筆 stage 6：只含後半、levelAccuracy 3 個值`, async ({ gamePage }) => {
      const t = await gamePage(game, { report: reportOf(game) }); try {
        await t.ready(); await playSecondHalf(t);
        await until(t, () => t.saves.length === saveCount, '打完第 6 關應送成績'); await t.advance(200);
        assert.equal(t.saves.length, saveCount, '只送 stage 6，不送 stage 3');
        for (const save of t.saves) {
          assert.equal(stat(save, 'TGame_stage'), 6);
          assert.equal(stat(save, 'TGame_levelAccuracy'), '1,1,1');
          assert.equal(stat(save, 'TGame_questionCount'), 3);
          assert.equal(stat(save, 'TGame_correct'), 3);
          const duration = stat(save, 'TGame_duration');
          assert.ok(duration >= 180000 && duration < 190000, `duration 只算後半約 180 秒：${duration}`);
        }
        assert.match(t.saves[0].data.submissionId, UUID_V4);
        if (game === 'TGame_double') assert.equal(t.saves[0].data.pairId, t.saves[1].data.pairId);
        // 再玩一次是新的一局，從第 1 關開始
        await t.page.click('#replay-btn'); await t.ready(); const s = await t.snapshot();
        assert.equal(s.level, 1); assert.ok(s.players.every(p => p.score === 0 && p.answers.length === 0));
      } finally { await t.close(); }
    });
    test(`second-half ${game} 第 4、5 關中途離開什麼都不送`, async ({ gamePage }) => {
      for (const stopAt of [4, 5]) {
        const t = await gamePage(game, { report: reportOf(game) }); try {
          await t.ready();
          for (let level = 4; level < stopAt; level++) { await t.answer(); await t.advance(60100); await t.page.click('.shared-stage-clear-btn'); await t.ready(); }
          await t.page.click('#leave-btn'); await confirmBox(t).waitFor({ state: 'visible', timeout: 2000 });
          await Promise.all([t.page.waitForURL('**/Select/index.html', { timeout: 5000 }), confirmBox(t).getByRole('button', { name: '離開', exact: true }).click()]);
          assert.deepEqual(t.saves, [], `第 ${stopAt} 關離開不得送成績`);
        } finally { await t.close(); }
      }
    });
    test(`second-half ${game} 打完第 6 關後離開，stage 6 沒送成功會重送`, async ({ gamePage }) => {
      const t = await gamePage(game, { report: reportOf(game) }); try {
        let failed = 0;
        await t.context.route('**/sessions', route => {
          if (route.request().method() === 'POST' && failed < saveCount) { failed += 1; return route.fulfill({ status: 500, body: '{}' }); }
          return route.fallback();
        });
        await t.ready(); await playSecondHalf(t);
        await until(t, () => failed === saveCount, '第一次送出應失敗'); await t.advance(200);
        assert.deepEqual(t.saves, []);
        await t.page.click('#leave-btn'); await confirmBox(t).waitFor({ state: 'visible', timeout: 2000 });
        await Promise.all([t.page.waitForURL('**/Select/index.html', { timeout: 5000 }), confirmBox(t).getByRole('button', { name: '離開', exact: true }).click()]);
        assert.equal(t.saves.length, saveCount); assert.ok(t.saves.every(s => stat(s, 'TGame_stage') === 6));
      } finally { await t.close(); }
    });
    test(`second-half ${game} 報表沒有前半或已有 stage 6：從第 1 關開始`, async ({ gamePage }) => {
      const done = firstHalfRecord('TGame', { mode: game === 'TGame_single' ? 'single' : 'double', day: Number(STUDENT.student1_day), stats: { stage: 6 } });
      for (const report of [{}, { [P1]: [firstHalf(done.mode), done], [P2]: [firstHalf(done.mode, P2)] }]) {
        const t = await gamePage(game, { report }); try {
          await t.ready(); assert.equal((await t.snapshot()).level, 1);
        } finally { await t.close(); }
      }
    });
  }
  test('second-half TGame_double 只有一位完成前半：從第 1 關開始', async ({ gamePage }) => {
    const t = await gamePage('TGame_double', { report: { [P1]: [firstHalf('double')] } }); try {
      await t.ready(); assert.equal((await t.snapshot()).level, 1);
    } finally { await t.close(); }
  });
}
