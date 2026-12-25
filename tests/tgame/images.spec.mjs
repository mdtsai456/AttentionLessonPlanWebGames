// 勇闖迷宮：開局等第一關的物品圖載完才開始；遊戲進行中題目圖片解碼逾時、換題逾時才改用文字卡。
// 測試名稱開頭的 round／images／viewport／flow／leave／second-half 可用 -g 篩選，例如 npx playwright test --project=tgame -g viewport。
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { test, setFirstRule, setRule, TEST_CSV } from './helpers.mjs';
for(const game of ['single','double']){
  test(`images ${game} 下載完成但解碼逾時仍須轉文字卡`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();await t.page.evaluate(()=>{
        const decode=HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode=function(){
          return this.classList.contains('item')&&!this.src.startsWith('data:')?new Promise(()=>{}):decode.call(this);
        };
      });
      await t.answer();await t.advance(2600);await t.ready();
      assert.ok(await t.page.evaluate(()=>[...document.querySelectorAll('.item')].every(i=>i.src.startsWith('data:image/svg+xml')&&i.complete&&i.naturalWidth>0)));
      await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.answers.length===2));
    }finally{await t.close();}
  });
  test(`images ${game} 第一關物品圖還沒載完不開局，等再久也不出文字卡；載完才出第一題`, async ({ gamePage }) => {
    const t=await gamePage(game,{stall:true});try{
      // 舊版等 8 秒就用文字卡開始。
      await t.advance(20000);
      await expect(t.page.locator('.webgame-image-wait')).toBeVisible();
      const waiting=await t.snapshot();assert.equal(waiting.playing,false);assert.equal(waiting.level,0);
      assert.ok(await t.page.evaluate(()=>[...document.querySelectorAll('.item')].every(i=>!i.getAttribute('src'))));
      t.release();await t.ready();
      await expect(t.page.locator('.webgame-image-wait')).toHaveCount(0);
      const images=await t.page.evaluate(()=>[...document.querySelectorAll('.item')].map(i=>({src:i.getAttribute('src'),width:i.naturalWidth})));
      assert.ok(images.every(i=>i.src.startsWith('img/items/')&&i.width>0));
      await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.answers.length===1));
    }finally{await t.close();}
  });
  test(`images ${game} 第一關物品圖第一次載不到（網路一時不穩）會再試，首題是圖不是文字卡`, async ({ gamePage }) => {
    const t=await gamePage(game,{flakyItems:true});try{
      await t.ready();
      const images=await t.page.evaluate(()=>[...document.querySelectorAll('.item')].map(i=>({src:i.getAttribute('src'),width:i.naturalWidth})));
      assert.ok(images.every(i=>i.src.startsWith('img/items/')&&i.width>0),JSON.stringify(images));
      await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.answers.length===1));
    }finally{await t.close();}
  });
  // 下面兩項用測試題庫（TEST_CSV），題目才能由測試指定；白飯、麵包有圖檔，測試題庫用不到，所以之前沒要過。
  test(`images ${game} 遊戲進行中預載的物品圖載不到不重試（時鐘在跑，不等）`, async ({ gamePage }) => {
    const t=await gamePage(game,{csv:TEST_CSV,flakyItems:true});try{
      await t.ready();
      // 進第 2 關時會預載第 2、3 關的物品；把第 3 關換成還沒要過圖的兩個。
      await setRule(t,3,{prompt:'測試題目',correct:['白飯'],wrong:['麵包']});
      await t.answer();await t.advance(60100);await t.page.click('#stage-continue');await t.ready();
      await expect.poll(()=>['白飯','麵包'].map(t.itemRequests)).toEqual([1,1]);
      // 開局會隔 1 秒再試；遊戲中等再久也不重試。
      await t.advance(3000);
      assert.deepEqual(['白飯','麵包'].map(t.itemRequests),[1,1]);
    }finally{await t.close();}
  });
  test(`images ${game} 再玩一次第一關的物品圖第一次載不到也會再試，首題是圖不是文字卡`, async ({ gamePage }) => {
    const t=await gamePage(game,{csv:TEST_CSV,flakyItems:true});try{
      await t.ready();
      for(let level=1;level<=6;level++){
        await t.answer();await t.advance(60100);
        if(level===3)await t.page.click('#mid-continue');else if(level<6)await t.page.click('#stage-continue');if(level<6)await t.ready();
      }
      await setRule(t,1,{prompt:'測試題目',correct:['白飯'],wrong:['麵包']});
      await t.page.click('[data-action="restart"]');await t.ready();
      const images=await t.page.evaluate(()=>[...document.querySelectorAll('.item')].map(i=>({src:i.getAttribute('src'),width:i.naturalWidth})));
      assert.ok(images.every(i=>i.src.startsWith('img/items/')&&i.width>0),JSON.stringify(images));
      assert.deepEqual(['白飯','麵包'].map(t.itemRequests),[2,2]);
    }finally{await t.close();}
  });
  test(`images ${game} 第一關物品圖確定載不到（404）照常開局，首題以可見文字卡作答`, async ({ gamePage }) => {
    const t=await gamePage(game,{noItems:true});try{
      await t.ready();
      await expect(t.page.locator('.webgame-image-wait')).toHaveCount(0);
      const images=await t.page.evaluate(()=>[...document.querySelectorAll('.item')].map(i=>({src:i.getAttribute('src'),width:i.naturalWidth})));
      assert.ok(images.every(i=>i.src.startsWith('data:image/svg+xml')&&i.width>0));
      // 文字卡拿掉 is-fading 後用 0.22 秒的 CSS transition 淡入，走真實時間、不受假時鐘控制：ready() 剛回來時可能還沒畫下一格，
      // opacity 仍是 0（CI 上遇過）。等它開始淡入；一直是 0（卡片被藏住）才算失敗。
      await expect.poll(()=>t.page.evaluate(()=>[...document.querySelectorAll('.item')].every(i=>getComputedStyle(i).opacity!=='0'))).toBe(true);
      await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.answers.length===1));
    }finally{await t.close();}
  });
  test(`images ${game} 換題逾時不能顯示空白或接受準備中的按鍵`, async ({ gamePage }) => {
    const t=await gamePage(game,{csv:TEST_CSV});const held=[];try{
      await t.ready();await t.context.route('**/img/items/late_*.webp',async route=>{await new Promise(r=>held.push(r));await route.abort().catch(()=>{});});
      await setFirstRule(t,{prompt:'測試題目',correct:['late_correct'],wrong:['late_wrong']});
      await t.answer();await t.advance(1800);await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.answers.length===1));await t.advance(650);
      assert.ok(await t.page.evaluate(()=>[...document.querySelectorAll('.item')].every(i=>i.getAttribute('src').startsWith('data:image/svg+xml')&&i.complete&&i.naturalWidth>0)));
      await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.answers.length===2));
    }finally{held.forEach(r=>r());await t.close();}
  });
}
