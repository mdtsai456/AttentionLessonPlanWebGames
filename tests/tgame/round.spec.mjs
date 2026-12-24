// 勇闖迷宮：作答與關卡時間（舊動畫、到期、裝置時鐘、長按、每關一開始就倒數、反應時間從題目出現起算）。
// 測試名稱開頭的 round／images／viewport／flow／leave／second-half／touch 可用 -g 篩選，例如 npx playwright test --project=tgame -g viewport。
import assert from 'node:assert/strict';
import { test } from './helpers.mjs';
for(const game of ['single','double']) {
  test(`round ${game} 舊動畫不能跳題或解除新關作答鎖`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();await t.advance(59500);await t.answer();await t.advance(600);await t.page.click('#stage-continue');await t.ready();
      await t.answer();await t.advance(880);await t.answer();await t.advance(2600);
      const s=await t.snapshot();assert.equal(s.level,2);for(const p of s.players){assert.equal(p.answers.length,2);assert.equal(p.questionCount,1);assert.equal(p.score,2);}
    }finally{await t.close();}
  });
  test(`round ${game} 到期後即使 tick 未執行也不計分`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();if(game==='double'){await t.answer();await t.advance(2600);}
      const before=await t.snapshot();
      // 停掉更新畫面的 tick（例如分頁在背景被節流），再讓實際時間過 61 秒：截止看遊戲時鐘，不靠 tick。
      // 遊戲排的計時器編號從 10 億起算（shared/game-runtime.js）。
      await t.page.evaluate(()=>{for(let id=1e9;id<1e9+10_000;id++)clearInterval(id);});await t.advance(61000);
      assert.equal((await t.snapshot()).playing,true,'tick 停掉了，關卡還沒結束');await t.answer();
      const after=await t.snapshot();assert.deepEqual(after.players.map(p=>p.answers.length),before.players.map(p=>p.answers.length));assert.equal(after.playing,false);
    }finally{await t.close();}
  });
  test(`round ${game} 剛好 60 秒結束，不等下一次更新畫面`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();await t.advance(60100);
      await t.page.click('#stage-continue');
      await t.page.clock.runFor(59999);assert.equal((await t.snapshot()).playing,true);
      await t.page.clock.runFor(1);assert.equal((await t.snapshot()).playing,false);
    }finally{await t.close();}
  });
  test(`round ${game} 時間到、畫面還沒更新時縮小視窗：這關結束，不停在暫停`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();
      await t.page.evaluate(()=>{for(let id=1e9;id<1e9+10_000;id++)clearInterval(id);});await t.advance(61000);
      await t.resize({width:320,height:400});
      const {playing,paused}=await t.snapshot();assert.deepEqual({playing,paused},{playing:false,paused:false});
    }finally{await t.close();}
  });
  // #150：裝置時鐘被往前調（setSystemTime 只動 Date、不動 performance.now），不算時間到。
  test(`round ${game} 裝置時鐘往前跳 61 秒，作答照常計分、關卡沒有結束`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();if(game==='double'){await t.answer();await t.advance(2600);}
      const before=await t.snapshot();await t.page.clock.setSystemTime(new Date(await t.page.evaluate(()=>Date.now()+61000)));await t.answer();
      const after=await t.snapshot();assert.deepEqual(after.players.map(p=>p.answers.length),before.players.map(p=>p.answers.length+1));assert.equal(after.playing,true);
    }finally{await t.close();}
  });
  test(`round ${game} 長按不得帶入下一題`, async ({ gamePage }) => {
    const t=await gamePage(game);try{await t.ready();await t.answer();await t.advance(2600);await t.answer({repeat:true});assert.ok((await t.snapshot()).players.every(p=>p.answers.length===1));}finally{await t.close();}
  });
}
// #188：雙人和單人一樣，每關一開始就倒數；每一題（含第一題）都記反應時間，從題目出現起算。
for(const game of ['single','double']){
  test(`round ${game} 每關一開始就倒數，沒人按鍵 60 秒到也結束這關`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();await t.advance(30000);const half=await t.snapshot();
      assert.equal(half.playing,true);assert.ok(half.seconds>=29&&half.seconds<=30,`開局 30 秒後應剩約 30 秒：${half.seconds}`);
      await t.advance(30100);const end=await t.snapshot();
      assert.equal(end.level,1);assert.equal(end.playing,false,'第 1 關 60 秒到就結束');
      assert.ok(end.players.every(p=>p.answers.length===0),'沒有人按鍵');
    }finally{await t.close();}
  });
  test(`round ${game} 第一題也記反應時間，從題目出現起算`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();await t.advance(3000);await t.answer();
      const samples=(await t.snapshot()).players.map(p=>p.reactionSamples);
      assert.ok(samples.every(list=>list.length===1&&list[0]>=2900&&list[0]<=3100),`每位玩家第一題都要有約 3000 ms 的反應時間：${JSON.stringify(samples)}`);
    }finally{await t.close();}
  });
}
test('round double 兩人各自從題目出現起算，先按的人不影響另一人', async ({ gamePage }) => {
  const t=await gamePage('double');try{
    await t.ready();await t.advance(3000);
    await t.answer({only:0});
    await t.advance(2000);
    await t.answer({only:1});
    const [p1,p2]=(await t.snapshot()).players.map(p=>p.reactionSamples);
    assert.equal(p1.length,1);assert.ok(p1[0]>=2900&&p1[0]<=3100,`玩家一約 3000 ms：${p1}`);
    assert.equal(p2.length,1);assert.ok(p2[0]>=4900&&p2[0]<=5100,`玩家二約 5000 ms：${p2}`);
    await t.advance(2600);await t.advance(1000);await t.answer();
    const after=(await t.snapshot()).players.map(p=>p.reactionSamples);
    assert.ok(after.every(list=>list.length===2),`第二題兩人都記到：${JSON.stringify(after)}`);
    assert.ok(after.every(list=>list[1]<5000),`之後的題目照常計時：${JSON.stringify(after)}`);
  }finally{await t.close();}
});
