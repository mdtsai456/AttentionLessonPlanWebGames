// 勇闖迷宮：支援寬度不遮擋、縮小暫停與恢復時的計時。
// 測試名稱開頭的 round／images／viewport／flow／leave／second-half 可用 -g 篩選，例如 npx playwright test --project=tgame -g viewport。
/* global players, state -- TGame 頁面的頂層變數與函式，在 page.evaluate 裡讀 */
import assert from 'node:assert/strict';
import { test } from './helpers.mjs';
test('viewport TGame_double 所有支援寬度的 HUD／回饋／提示／進度條不遮擋', async ({ gamePage }) => {
  const t=await gamePage('TGame_double');try{
    await t.ready();await t.page.evaluate(()=>document.fonts.ready);await t.answer();
    for(const width of [700,721,768,820,900,1024,1440])for(const height of [500,620]){
      await t.resize({width,height});
      const clashes=await t.page.evaluate(()=>{const found=[];for(const lane of document.querySelectorAll('.lane')){const sels=['.hud-score','.round','.prompt','.feedback','.progress-panel'];const rects=sels.map(s=>lane.querySelector(s).getBoundingClientRect());for(let i=0;i<rects.length;i++)for(let j=i+1;j<rects.length;j++){const a=rects[i],b=rects[j];if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)found.push([sels[i],sels[j]]);}const lr=lane.getBoundingClientRect();rects.forEach((r,i)=>{if(r.left<lr.left||r.right>lr.right)found.push(['clipped',sels[i]]);});}return found;});
      assert.deepEqual(clashes,[],`${width}×${height} 元件遮擋`);
    }
  }finally{await t.close();}
});
for(const game of ['TGame_single','TGame_double']){
  test(`viewport ${game} 恢復準備中再次縮小必須重新按繼續`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();await t.advance(5000);await t.resize({width:320,height:400});await t.advance(1000);
      const before=await t.snapshot();await t.resize({width:900,height:620});
      await t.page.evaluate(()=>{
        const decode=HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode=async function(){
          if(this.classList.contains('item'))await new Promise(r=>setTimeout(r,250));
          return decode.call(this);
        };
      });
      await t.page.getByRole('button',{name:'繼續',exact:true}).click();await t.resize({width:320,height:400});await t.advance(50);
      await t.resize({width:900,height:620});for(let i=0;i<10;i++)await t.advance(100);
      assert.equal((await t.snapshot()).paused,true);assert.equal((await t.snapshot()).remaining,before.remaining);
      assert.ok(await t.page.getByRole('dialog',{name:'遊戲暫停',exact:true}).isVisible());await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.answers.length===0));
      await t.page.getByRole('button',{name:'繼續',exact:true}).click();
      for(let i=0;i<20&&(await t.snapshot()).paused;i++)await t.advance(50);
      assert.equal((await t.snapshot()).paused,false);
      await t.advance(500);await t.answer();const samples=await t.page.evaluate(g=>(g==='TGame_single'?[state]:[players.p1,players.p2]).map(p=>p.reactionSamples[0]),game);
      assert.ok(samples.every(ms=>ms>=5500&&ms<=5800),`重新恢復有效反應時間：${samples}`);
    }finally{await t.close();}
  });
  test(`viewport ${game} 錯答重試保留思考時間，多次暫停仍累計有效時間`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();await t.page.evaluate(g=>{
        const ps=g==='TGame_single'?[state]:[players.p1,players.p2];
        ps.forEach((p,i)=>{
          const left=p.currentQuestion.correct!=='left';
          const key=i===0?(left?'a':'d'):(left?'ArrowLeft':'ArrowRight');
          document.dispatchEvent(new KeyboardEvent('keydown',{key,code:key==='a'?'KeyA':key==='d'?'KeyD':key,bubbles:true}));
        });
      },game);
      await t.advance(1080);await t.advance(5000);await t.resize({width:320,height:400});await t.advance(20000);
      await t.resize({width:900,height:620});await t.page.getByRole('button',{name:'繼續',exact:true}).click();await t.advance(1000);
      await t.resize({width:320,height:400});await t.advance(20000);await t.resize({width:900,height:620});
      await t.page.getByRole('button',{name:'繼續',exact:true}).click();await t.advance(500);await t.answer();
      const samples=await t.page.evaluate(g=>(g==='TGame_single'?[state]:[players.p1,players.p2]).map(p=>p.reactionSamples[1]),game);
      assert.ok(samples.every(ms=>ms>=6400&&ms<=6700),`重試有效反應時間應約 6500 ms：${samples}`);
    }finally{await t.close();}
  });
  test(`viewport ${game} 同題保留暫停前思考時間並排除暫停時間`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();await t.advance(5000);await t.resize({width:320,height:400});await t.advance(20000);
      await t.resize({width:900,height:620});await t.advance(5000);await t.page.getByRole('button',{name:'繼續',exact:true}).click();
      await t.advance(1000);await t.answer();
      const samples=await t.page.evaluate(g=>(g==='TGame_single'?[state]:[players.p1,players.p2]).map(p=>p.reactionSamples[0]),game);
      assert.ok(samples.every(ms=>ms>=5900&&ms<=6200),`有效反應時間應約 6000 ms：${samples}`);
    }finally{await t.close();}
  });
  test(`viewport ${game} 縮小時保留時間與分數、恢復尺寸不能自動繼續`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.ready();await t.answer();await t.advance(200);await t.resize({width:320,height:400});
      const before=await t.snapshot();assert.equal(before.paused,true);await t.answer();await t.advance(20000);const after=await t.snapshot();assert.equal(after.remaining,before.remaining);assert.deepEqual(after.players.map(p=>p.score),before.players.map(p=>p.score));
      await t.resize({width:900,height:620});assert.equal((await t.snapshot()).paused,true);await t.advance(5000);assert.equal((await t.snapshot()).remaining,before.remaining);
      await t.page.getByRole('button',{name:'繼續',exact:true}).click();await t.advance(300);await t.answer();await t.advance(2600);
      const resumed=await t.snapshot();assert.equal(resumed.paused,false);assert.ok(resumed.players.every(p=>p.answers.length===2&&p.seq===2&&p.score===2));assert.ok(resumed.remaining<before.remaining);
    }finally{await t.close();}
  });
}
// #188：雙人和單人一樣，每關一開始就倒數。開局就太窄時停在 60 秒，按「繼續」後照常倒數，不用等誰先按鍵。
for(const game of ['TGame_single','TGame_double']){
  test(`viewport ${game} 開局就太窄時倒數停在 60 秒，繼續後不按鍵也照常倒數`, async ({ gamePage }) => {
    const t=await gamePage(game,{width:500,height:400});try{
      await t.ready();assert.equal((await t.snapshot()).paused,true);await t.advance(20000);assert.equal((await t.snapshot()).remaining,60);
      await t.resize({width:1024,height:768});await t.page.getByRole('button',{name:'繼續',exact:true}).click();
      for(let i=0;i<20&&(await t.snapshot()).paused;i++)await t.advance(50);
      await t.advance(5000);const {remaining}=await t.snapshot();
      assert.ok(remaining>=54&&remaining<=55,`繼續後 5 秒應剩約 55 秒：${remaining}`);
    }finally{await t.close();}
  });
}
