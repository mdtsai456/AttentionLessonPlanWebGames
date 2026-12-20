// 勇闖迷宮：題目圖片解碼逾時、預載逾時、換題逾時都改用文字卡。
// 測試名稱開頭的 round／images／viewport／flow／leave／second-half 可用 -g 篩選，例如 npx playwright test --project=tgame -g viewport。
/* global stageRules -- TGame 頁面的頂層變數與函式，在 page.evaluate 裡讀 */
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { test } from './helpers.mjs';
for(const game of ['TGame_single','TGame_double']){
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
  test(`images ${game} 預載逾時首題以可見文字卡作答`, async ({ gamePage }) => {
    const t=await gamePage(game,{stall:true});try{
      await t.advance(8100);await t.ready();
      const images=await t.page.evaluate(()=>[...document.querySelectorAll('.item')].map(i=>({src:i.getAttribute('src'),width:i.naturalWidth})));
      assert.ok(images.every(i=>i.src.startsWith('data:image/svg+xml')&&i.width>0));
      // 文字卡拿掉 is-fading 後用 0.22 秒的 CSS transition 淡入，走真實時間、不受假時鐘控制：ready() 剛回來時可能還沒畫下一格，
      // opacity 仍是 0（CI 上遇過）。等它開始淡入；一直是 0（卡片被藏住）才算失敗。
      await expect.poll(()=>t.page.evaluate(()=>[...document.querySelectorAll('.item')].every(i=>getComputedStyle(i).opacity!=='0'))).toBe(true);
      await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.answers.length===1));
    }finally{await t.close();}
  });
  test(`images ${game} 換題逾時不能顯示空白或接受準備中的按鍵`, async ({ gamePage }) => {
    const t=await gamePage(game);const held=[];try{
      await t.ready();await t.context.route('**/img/items/late_*.png',async route=>{await new Promise(r=>held.push(r));await route.abort().catch(()=>{});});
      await t.page.evaluate(()=>{stageRules[0]={prompt:'測試題目',correct:['late_correct'],wrong:['late_wrong']};});
      await t.answer();await t.advance(1800);await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.answers.length===1));await t.advance(650);
      assert.ok(await t.page.evaluate(()=>[...document.querySelectorAll('.item')].every(i=>i.getAttribute('src').startsWith('data:image/svg+xml')&&i.complete&&i.naturalWidth>0)));
      await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.answers.length===2));
    }finally{held.forEach(r=>r());await t.close();}
  });
}
