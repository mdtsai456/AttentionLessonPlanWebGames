// 勇闖迷宮：作答與關卡時間（舊動畫、到期、裝置時鐘、長按、雙人開始計時前的等待）。
// 測試名稱開頭的 round／images／viewport／flow／leave／second-half 可用 -g 篩選，例如 npx playwright test --project=tgame -g viewport。
/* global endLevel, players, session, state -- TGame 頁面的頂層變數與函式，在 page.evaluate 裡讀 */
import assert from 'node:assert/strict';
import { test } from './helpers.mjs';
for(const game of ['TGame_single','TGame_double']) {
  test(`round ${game} 舊動畫不能跳題或解除新關作答鎖`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();await t.answer();await t.advance(200);await t.page.evaluate(()=>endLevel());await t.page.click('.shared-stage-clear-btn');await t.ready();
      await t.answer();await t.advance(880);await t.answer();await t.advance(2600);
      const s=await t.snapshot();assert.equal(s.level,2);for(const p of s.players){assert.equal(p.answers.length,2);assert.equal(p.seq,1);assert.equal(p.score,2);}
    }finally{await t.close();}
  });
  test(`round ${game} 到期後即使 tick 未執行也不計分`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();if(game==='TGame_double'){await t.answer();await t.advance(2600);}
      const before=await t.snapshot();
      // 停掉每秒的 tick（例如分頁在背景被節流），再讓實際時間過 61 秒：截止看遊戲時鐘，不靠 tick。
      await t.page.evaluate(g=>clearInterval(g==='TGame_double'?session.timerId:state.timerId),game);await t.advance(61000);await t.answer();
      const after=await t.snapshot();assert.deepEqual(after.players.map(p=>p.answers.length),before.players.map(p=>p.answers.length));assert.equal(after.playing,false);
    }finally{await t.close();}
  });
  // #150：裝置時鐘被往前調（setSystemTime 只動 Date、不動 performance.now），不算時間到。
  test(`round ${game} 裝置時鐘往前跳 61 秒，作答照常計分、關卡沒有結束`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();if(game==='TGame_double'){await t.answer();await t.advance(2600);}
      const before=await t.snapshot();await t.page.clock.setSystemTime(new Date(await t.page.evaluate(()=>Date.now()+61000)));await t.answer();
      const after=await t.snapshot();assert.deepEqual(after.players.map(p=>p.answers.length),before.players.map(p=>p.answers.length+1));assert.equal(after.playing,true);
    }finally{await t.close();}
  });
  test(`round ${game} 長按不得帶入下一題`, async ({ gamePage }) => {
    const t=await gamePage(game);try{await t.ready();await t.answer();await t.advance(2600);await t.answer({repeat:true});assert.ok((await t.snapshot()).players.every(p=>p.answers.length===1));}finally{await t.close();}
  });
}
test('round TGame_double 按鍵開始前的等待不計入反應時間', async ({ gamePage }) => {
  const t=await gamePage('TGame_double');try{
    await t.ready();await t.advance(30000);
    await t.page.evaluate(()=>document.dispatchEvent(new KeyboardEvent('keydown',{code:players.p1.currentQuestion.correct==='left'?'KeyA':'KeyD',bubbles:true})));
    await t.advance(3000);
    await t.page.evaluate(()=>document.dispatchEvent(new KeyboardEvent('keydown',{code:players.p2.currentQuestion.correct==='left'?'ArrowLeft':'ArrowRight',bubbles:true})));
    const [p1,p2]=await t.page.evaluate(()=>[players.p1.reactionSamples.slice(),players.p2.reactionSamples.slice()]);
    assert.ok([...p1,...p2].every(ms=>ms<30000),`開始前的等待被算進反應時間：${p1} / ${p2}`);
    assert.equal(p2.length,1);assert.ok(p2[0]>=2900&&p2[0]<=3100,`玩家二應從開始計時起算約 3000 ms：${p2}`);
    assert.deepEqual(p1,[],'按鍵開始的那一下沒有可量的反應時間，不列入平均');
    await t.advance(2600);await t.advance(1000);await t.answer();
    const after=await t.page.evaluate(()=>[players.p1.reactionSamples.slice(),players.p2.reactionSamples.slice()]);
    assert.equal(after[0].length,1);assert.ok(after.flat().every(ms=>ms<5000),`之後的題目照常計時：${after}`);
  }finally{await t.close();}
});
