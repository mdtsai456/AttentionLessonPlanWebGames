// 勇闖迷宮：暫停只換一題、PNG 404 文字卡、中場離開、六關存檔與重玩、雙人共用 submissionId。
// 測試名稱開頭的 round／images／viewport／flow／leave／second-half 可用 -g 篩選，例如 npx playwright test --project=tgame -g viewport。
import assert from 'node:assert/strict';
import { test, setFirstRule, until, TEST_CSV, PLAYER1, PLAYER2, firstHalfRecord } from './helpers.mjs';
import { UUID_V4 } from '../support/helpers.mjs';
for(const game of ['single','double']){
  test(`viewport ${game} near／turn／decode／arrive 暫停均只換一題`, async ({ gamePage }) => {
    for(const at of [200,1200,1750,1900]){
      const t=await gamePage(game);try{
        await t.ready();await t.answer();await t.advance(at);await t.resize({width:320,height:400});await t.advance(2500);
        const paused=await t.snapshot();assert.ok(paused.players.every(p=>p.questionCount===1&&p.answers.length===1&&p.score===1),`暫停時點 ${at}`);
        await t.resize({width:900,height:620});await t.resume();await t.advance(300);await t.answer();await t.advance(2600);
        assert.ok((await t.snapshot()).players.every(p=>p.questionCount===2&&p.answers.length===2&&p.score===2),`恢復時點 ${at}`);
      }finally{await t.close();}
    }
  });
  test(`images ${game} PNG 404 仍顯示同物品名稱文字卡`, async ({ gamePage }) => {
    const t=await gamePage(game,{csv:TEST_CSV});try{
      await t.ready();await t.context.route('**/img/items/missing_*.webp',r=>r.fulfill({status:404,body:''}));
      await setFirstRule(t,{prompt:'遺失圖片',correct:['missing_correct'],wrong:['missing_wrong']});await t.answer();await t.advance(2600);
      const cards=await t.page.evaluate(()=>[...document.querySelectorAll('.item')].map(i=>({src:i.getAttribute('src'),alt:i.alt,width:i.naturalWidth})));
      assert.ok(cards.every(i=>i.src.startsWith('data:image/svg+xml')&&i.width>0&&['missing_correct','missing_wrong'].includes(i.alt)));await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.score===2));
    }finally{await t.close();}
  });
  test(`flow ${game} 六關中場結算重玩與存檔`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();for(let level=1;level<=6;level++){
        await t.answer();await t.advance(60100);assert.equal((await t.snapshot()).playing,false);
        if(level===3)await t.page.click('#mid-continue');else if(level<6)await t.page.click('#stage-continue');if(level<6)await t.ready();
      }
      // 中場先送第 3 關，打完再用同一個 submissionId 送第 6 關（後端更新同一列）。
      const n=game==='single'?1:2;
      assert.ok(await t.page.locator('#result').isVisible());assert.deepEqual(t.saves.map(s=>s.data.stats.find(x=>x.apiname==='TGame_stage').value),[...Array(n).fill(3),...Array(n).fill(6)]);
      assert.deepEqual(t.saves.slice(n).map(s=>s.data.submissionId),t.saves.slice(0,n).map(s=>s.data.submissionId),'第 6 關要沿用中場的 submissionId');
      await t.page.click('[data-action="restart"]');await t.ready();const s=await t.snapshot();assert.equal(s.level,1);assert.ok(s.players.every(p=>p.score===0&&p.answers.length===0));
    }finally{await t.close();}
  });
}
for(const game of ['single','double']){
  test(`flow ${game} 結算出現時焦點在結算上；按「離開」不再問，也不重送`, async ({ gamePage }) => {
    const t=await gamePage(game,{report:game==='single'?{[PLAYER1.key]:[firstHalfRecord('TGame')]}:{[PLAYER1.key]:[firstHalfRecord('TGame',{mode:'double'})],[PLAYER2.key]:[firstHalfRecord('TGame',{mode:'double',day:PLAYER2.day})]}});try{
      await t.ready();for(let level=4;level<=6;level++){await t.answer();await t.advance(60100);if(level<6){await t.page.click('#stage-continue');await t.ready();}}
      assert.equal(await t.page.evaluate(()=>document.activeElement.id),'result');
      assert.ok(await t.page.getByRole('dialog',{name:'挑戰完成！'}).isVisible());
      await Promise.all([t.page.waitForURL('**/Select/index.html',{timeout:5000}),t.page.click('#leave-btn')]);
      assert.equal(t.saves.length,game==='single'?1:2);
    }finally{await t.close();}
  });
}
test('flow double 兩位玩家成績共用同一個 submissionId、不送 pairId，重玩換新', async ({ gamePage }) => {
  const t=await gamePage('double');try{
    await t.toMidBreak();await t.page.click('#mid-continue');await t.ready();
    for(let level=4;level<=6;level++){await t.answer();await t.advance(60100);if(level<6){await t.page.click('#stage-continue');await t.ready();}}
    // 中場兩筆第 3 關＋六關結束兩筆第 6 關，都是同一局的 submissionId；後端用它推導 pair_id（#196）。
    await until(t,()=>t.saves.length===4,'六關結束應再存兩筆');
    const first=t.saves.map(s=>s.data.submissionId);
    assert.match(first[0],UUID_V4,`submissionId 應為 UUID v4：${first[0]}`);assert.ok(first.every(id=>id===first[0]));
    assert.ok(t.saves.every(s=>!('pairId' in s.data)),'不送 pairId');
    await t.page.click('[data-action="restart"]');await t.toMidBreak();
    await Promise.all([t.page.waitForURL('**/Select/index.html',{timeout:5000}),t.page.click('#mid-lobby')]);
    const second=t.saves.slice(4).map(s=>s.data.submissionId);
    assert.equal(second.length,2);assert.equal(second[0],second[1]);assert.notEqual(second[0],first[0],'重玩應換新的 submissionId，不能蓋掉上一局');
  }finally{await t.close();}
});
