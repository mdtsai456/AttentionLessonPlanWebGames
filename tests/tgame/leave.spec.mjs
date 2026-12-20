// 勇闖迷宮：離開先在頁面內確認、存檔失敗與逾時的提示、重送用該關結束當下的快照、讀不到 CSV 的預設題目。
// 測試名稱開頭的 round／images／viewport／flow／leave／second-half 可用 -g 篩選，例如 npx playwright test --project=tgame -g viewport。
/* global DEFAULT_STAGE_RULES, levelItemIds, makeQuestion, session, stageRules, state -- TGame 頁面的頂層變數與函式，在 page.evaluate 裡讀 */
import assert from 'node:assert/strict';
import { test, until } from './helpers.mjs';
for(const game of ['TGame_single','TGame_double']){
  const lobby=game==='TGame_single'?'#btn-lobby':'#mid-lobby';
  const next=game==='TGame_single'?'#btn-next-stage':'#mid-continue';
  const saveCount=game==='TGame_single'?1:2;
  // 離開先在頁面內確認（shared/leave-confirm.js），不再跳瀏覽器的離開詢問。
  const confirmBox=t=>t.page.getByRole('dialog',{name:'確定要離開嗎？'});
  const stay=t=>confirmBox(t).getByRole('button',{name:'繼續遊戲',exact:true});
  const go=t=>confirmBox(t).getByRole('button',{name:'離開',exact:true});
  const stages=t=>t.saves.map(s=>s.data.stats.find(x=>x.apiname==='TGame_stage').value);
  const playToEnd=async t=>{for(let level=4;level<=6;level++){await t.answer();await t.advance(60100);if(level<6){await t.page.click('.shared-stage-clear-btn');await t.ready();}}};
  test(`leave ${game} 第 4 關按離開再取消不多存，打完六關只多存第 6 關`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.toMidBreak();await t.page.click(next);await t.ready();await t.advance(200);assert.deepEqual(stages(t),Array(saveCount).fill(3),'到中場應先送第 3 關');
      await t.page.click('#leave-btn');await confirmBox(t).waitFor({state:'visible',timeout:2000});
      await stay(t).click();await t.advance(200);
      assert.equal(await confirmBox(t).count(),0,'按繼續遊戲後確認框應關閉');
      assert.equal(t.saves.length,saveCount,'取消離開不得多送成績');
      assert.ok(t.page.url().includes(`/${game}/`),'取消後應留在遊戲頁');
      assert.equal(await t.page.locator('#leave-btn').isEnabled(),true,'取消後「離開」應可再按');
      await playToEnd(t);await until(t,()=>t.saves.length===2*saveCount,'六關結束應存檔');await t.advance(200);
      assert.deepEqual(stages(t),[...Array(saveCount).fill(3),...Array(saveCount).fill(6)],'取消過的離開不得多留一筆第 3 關成績');
      assert.deepEqual(t.dialogs,[],'不得出現瀏覽器原生對話框');
    }finally{await t.close();}
  });
  test(`leave ${game} 遊玩中取消離開照常繼續，確定離開才存已完成關卡`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      // 中場送第 3 關是非同步的（請求經過攔截），先等它送到，下面「取消離開不得多送」才比得準。
      await t.toMidBreak();await until(t,()=>t.saves.length===saveCount,'到中場應先送第 3 關');
      await t.page.click(next);await t.ready();await t.startTimer();
      await t.page.click('#leave-btn');await confirmBox(t).waitFor({state:'visible',timeout:2000});
      assert.equal(await t.page.evaluate(()=>window.WebGameRuntime.paused),true,'確認框開著時遊戲應暫停');
      await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.score===3),'確認框開著時按鍵不得作答');
      await stay(t).click();await t.advance(200);
      assert.deepEqual(stages(t),Array(saveCount).fill(3),'只有中場先送的第 3 關，取消離開不得多送');
      assert.equal(await t.page.evaluate(()=>window.WebGameRuntime.paused),false,'取消後遊戲應恢復');
      const before=await t.snapshot();assert.equal(before.playing,true);assert.equal(before.level,4);
      await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.score===4),'取消後應可繼續作答');
      await t.page.click('#leave-btn');await confirmBox(t).waitFor({state:'visible',timeout:2000});
      await Promise.all([t.page.waitForURL('**/Select/index.html',{timeout:5000}),go(t).click()]);
      assert.deepEqual(stages(t),Array(saveCount).fill(3),'確定離開應存已完成的前三關');
      assert.deepEqual(t.dialogs,[],'不得出現瀏覽器原生對話框');
    }finally{await t.close();}
  });
  test(`leave ${game} 中場回大廳不詢問，直接存檔離開`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.toMidBreak();
      // 若中場回大廳也要確認，這裡回答取消，導頁就不會發生。
      await t.page.evaluate(()=>{window.confirmLeave=async()=>false;});
      await Promise.all([t.page.waitForURL('**/Select/index.html',{timeout:5000}),t.page.click(lobby)]);
      assert.deepEqual(stages(t),Array(saveCount).fill(3));
      assert.deepEqual(t.dialogs,[],'不得出現瀏覽器原生對話框');
    }finally{await t.close();}
  });
  test(`viewport ${game} 暫停畫面離開先確認：取消仍停在暫停畫面，確定才存檔離開`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.toMidBreak();await t.page.click(next);await t.ready();await t.answer();await t.resize({width:320,height:400});
      const pause=t.page.getByRole('dialog',{name:'遊戲暫停',exact:true});
      const leave=pause.getByRole('button',{name:'離開',exact:true});
      await leave.click();await confirmBox(t).waitFor({state:'visible',timeout:2000});
      await stay(t).click();await t.advance(200);
      assert.deepEqual(stages(t),Array(saveCount).fill(3),'只有中場先送的第 3 關，取消離開不得多送');
      assert.ok(t.page.url().includes(`/${game}/`),'取消後應留在遊戲頁');
      assert.ok(await pause.isVisible(),'取消後仍應停在暫停畫面');assert.equal((await t.snapshot()).paused,true);
      assert.equal(await leave.isEnabled(),true,'取消離開後「離開」不得卡在停用');
      await leave.click();await confirmBox(t).waitFor({state:'visible',timeout:2000});
      await Promise.all([t.page.waitForURL('**/Select/index.html',{timeout:5000}),go(t).click()]);
      assert.deepEqual(stages(t),Array(saveCount).fill(3),'確定離開應存已完成的前三關');
      assert.deepEqual(t.dialogs,[],'不得出現瀏覽器原生對話框');
    }finally{await t.close();}
  });
  // 確定離開後遊戲維持暫停到導頁（review R3）：存檔慢時第 6 關倒數不能跑完、不能作答，不能多送第 6 關成績。
  // 存檔請求 10 秒沒回應會逾時：中場自動送的那次在打第 4、5 關時已逾時，離開時用同一筆重送。
  test(`leave ${game} 確定離開時中場的第 3 關還沒送完：計時凍結、不能作答，送完才導頁`, async ({ gamePage }) => {
    const t=await gamePage(game);const gate=[];const sent=[];try{
      // 存檔請求卡住，直到斷言完成才回覆（模擬很慢的網路）；中場先送的第 3 關也一直卡著。
      await t.context.route('**/sessions',async route=>{
        if(route.request().method()!=='POST')return route.fallback();
        sent.push(JSON.parse(route.request().postData()||'{}'));await new Promise(r=>gate.push(r));
        await route.fulfill({status:201,contentType:'application/json',body:'{}'}).catch(()=>{});
      });
      await t.toMidBreak();await t.page.click(next);await t.ready();
      for(let level=4;level<=5;level++){await t.answer();await t.advance(60100);await t.page.click('.shared-stage-clear-btn');await t.ready();}
      await t.startTimer();await t.answer();await t.advance(2600);
      const base=sent.length;assert.equal(base,saveCount,'中場應已自動送過第 3 關（卡住後逾時）');
      const clock=()=>t.page.evaluate(g=>{const s=g==='TGame_single'?state:session;return {level:s.level,playing:s.playing,leftMs:s.levelDeadline-window.WebGameRuntime.now()};},game);
      const before=await clock();const scores=(await t.snapshot()).players.map(p=>p.score);
      await t.page.click('#leave-btn');await confirmBox(t).waitFor({state:'visible',timeout:2000});await go(t).click();
      await until(t,()=>sent.length===base+saveCount,'離開時應重送第 3 關檢查點');
      assert.equal(await t.page.evaluate(()=>window.WebGameRuntime.paused),true,'存檔期間遊戲應維持暫停');
      // 加上後面作答的 2.6 秒仍在 10 秒逾時內，確認的是「還在等後端」的這段時間。
      await t.advance(5000);
      const during=await clock();
      assert.equal(during.level,6);assert.equal(during.playing,true,'存檔期間第 6 關不得因倒數結束');assert.equal(during.leftMs,before.leftMs,'存檔期間倒數應凍結');
      assert.equal(await t.page.locator('#result').isVisible(),false,'存檔期間不得進入結算');
      await t.answer();await t.advance(2600);assert.deepEqual((await t.snapshot()).players.map(p=>p.score),scores,'存檔期間按鍵不得作答');
      assert.equal(sent.length,base+saveCount,'存檔期間不得多送成績');
      await Promise.all([t.page.waitForURL('**/Select/index.html',{timeout:5000}),Promise.resolve().then(()=>gate.forEach(r=>r()))]);
      assert.deepEqual(sent.map(s=>s.data.stats.find(x=>x.apiname==='TGame_stage').value),Array(base+saveCount).fill(3),'只送已完成的第 3 關');
      assert.equal(new Set(sent.map(s=>s.data.caseId+s.data.submissionId)).size,saveCount,'重送沿用同一個 submissionId');
      assert.equal(t.saves.length,0,'不得有其他成績送出');
      assert.deepEqual(t.dialogs,[],'不得出現瀏覽器原生對話框');
    }finally{gate.forEach(r=>r());await t.close();}
  });
  // 到中場自動送的第 3 關失敗時，第 4 關按離開要用同一筆（同一個 submissionId）重送。
  test(`leave ${game} 中場自動送第 3 關失敗，第 4 關離開時用同一筆重送`, async ({ gamePage }) => {
    const t=await gamePage(game);const failed=[];try{
      await t.context.route('**/sessions',async route=>{
        if(route.request().method()!=='POST')return route.fallback();
        const body=JSON.parse(route.request().postData()||'{}');
        if(!failed.some(f=>f.data.caseId===body.data.caseId)){failed.push(body);return route.fulfill({status:500,contentType:'application/json',body:'{}'});}
        return route.fallback();
      });
      await t.toMidBreak();await until(t,()=>failed.length===saveCount,'中場應自動送第 3 關');
      assert.equal(t.saves.length,0,'中場那次失敗了，還沒有存好的成績');
      await t.page.click(next);await t.ready();await t.startTimer();
      await t.page.click('#leave-btn');await confirmBox(t).waitFor({state:'visible',timeout:2000});
      await Promise.all([t.page.waitForURL('**/Select/index.html',{timeout:5000}),go(t).click()]);
      assert.deepEqual(stages(t),Array(saveCount).fill(3),'離開時重送第 3 關');
      for(const save of t.saves){
        const original=failed.find(f=>f.data.caseId===save.data.caseId);
        assert.equal(save.data.submissionId,original.data.submissionId,'重送沿用同一個 submissionId');
      }
      assert.deepEqual(t.dialogs,[],'不得出現瀏覽器原生對話框');
    }finally{await t.close();}
  });
  // 重送第 3 關要用中場當下的快照：第 4、5 關的作答、反應時間與遊玩時間都不能算進去。
  const stat=(save,name)=>save.data.stats.find(x=>x.apiname===name).value;
  test(`leave ${game} 中場第 3 關沒送成，打到第 5 關才離開：重送內容與中場那次相同`, async ({ gamePage }) => {
    const t=await gamePage(game);const failed=[];try{
      await t.context.route('**/sessions',async route=>{
        if(route.request().method()!=='POST')return route.fallback();
        const body=JSON.parse(route.request().postData()||'{}');
        if(!failed.some(f=>f.data.caseId===body.data.caseId)){failed.push(body);return route.fulfill({status:500,contentType:'application/json',body:'{}'});}
        return route.fallback();
      });
      await t.toMidBreak();await until(t,()=>failed.length===saveCount,'中場應自動送第 3 關');
      await t.page.click(next);await t.ready();await t.answer();await t.advance(60100);
      await t.page.click('.shared-stage-clear-btn');await t.ready();await t.answer();await t.advance(2600);
      assert.ok((await t.snapshot()).players.every(p=>p.answers.length===5),'第 4、5 關已有作答');
      await t.page.click('#leave-btn');await confirmBox(t).waitFor({state:'visible',timeout:2000});
      await Promise.all([t.page.waitForURL('**/Select/index.html',{timeout:5000}),go(t).click()]);
      assert.equal(t.saves.length,saveCount);
      for(const save of t.saves){
        const original=failed.find(f=>f.data.caseId===save.data.caseId);
        assert.deepEqual(save.data,original.data,'重送第 3 關要和中場那次一模一樣');
        assert.equal(stat(save,'TGame_stage'),3);
        assert.equal(stat(save,'TGame_questionCount'),3);assert.equal(stat(save,'TGame_correct'),3);assert.equal(stat(save,'TGame_wrong'),0);
        assert.equal(stat(save,'TGame_levelAccuracy'),'1,1,1');
        const duration=stat(save,'TGame_duration');
        assert.ok(duration>=180000&&duration<190000,`duration 只算到第 3 關結束：${duration}`);
        assert.equal(save.data.endTime-save.data.startTime,duration,'endTime 是第 3 關結束當下');
      }
      assert.deepEqual(t.dialogs,[],'不得出現瀏覽器原生對話框');
    }finally{await t.close();}
  });
  // 第 6 關送失敗後在結算畫面停了 5 分鐘才按返回重送：時間只算到第 6 關結束。
  test(`flow ${game} 第 6 關沒送成，結算畫面停 5 分鐘才重送：內容與打完當下相同`, async ({ gamePage }) => {
    const t=await gamePage(game);let allow=true;const failed=[];try{
      await t.context.route('**/sessions',async route=>{
        if(route.request().method()!=='POST'||allow)return route.fallback();
        failed.push(JSON.parse(route.request().postData()||'{}'));
        return route.fulfill({status:500,contentType:'application/json',body:'{}'});
      });
      await t.toMidBreak();await t.page.click(next);await t.ready();
      allow=false;await playToEnd(t);
      await t.page.locator('#result').waitFor({state:'visible',timeout:5000});
      await until(t,()=>failed.length===saveCount,'打完應自動送第 6 關');
      await t.advance(300000);allow=true;
      await Promise.all([t.page.waitForURL('**/Select/index.html',{timeout:5000}),t.page.click('#back-btn')]);
      const sixes=t.saves.filter(s=>stat(s,'TGame_stage')===6);
      assert.equal(sixes.length,saveCount);
      for(const save of sixes){
        const original=failed.find(f=>f.data.caseId===save.data.caseId);
        assert.deepEqual(save.data,original.data,'重送第 6 關要和打完當下一模一樣');
        assert.equal(stat(save,'TGame_questionCount'),6);assert.equal(stat(save,'TGame_levelAccuracy'),'1,1,1,1,1,1');
        const duration=stat(save,'TGame_duration');
        assert.ok(duration>=360000&&duration<375000,`duration 不含停在結算畫面的時間：${duration}`);
        assert.equal(save.data.endTime-save.data.startTime,duration,'endTime 是第 6 關結束當下');
      }
      assert.deepEqual(t.dialogs,[],'不得出現瀏覽器原生對話框');
    }finally{await t.close();}
  });
  // 離開時存檔失敗不能默默丟掉：提示「成績還沒存好」，再試一次成功才導頁，用同一個 submissionId。
  test(`leave ${game} 離開時存檔失敗：提示可再試一次，重試成功才導頁`, async ({ gamePage }) => {
    const t=await gamePage(game);const failed=[];let allow=false;try{
      await t.context.route('**/sessions',async route=>{
        if(route.request().method()!=='POST')return route.fallback();
        if(allow)return route.fallback();
        failed.push(JSON.parse(route.request().postData()||'{}'));
        return route.fulfill({status:500,contentType:'application/json',body:'{}'});
      });
      await t.toMidBreak();await until(t,()=>failed.length===saveCount,'中場應自動送第 3 關');
      await t.page.click(next);await t.ready();await t.startTimer();
      await t.page.click('#leave-btn');await confirmBox(t).waitFor({state:'visible',timeout:2000});await go(t).click();
      const box=t.page.getByRole('alertdialog',{name:'成績還沒存好'});
      await box.waitFor({state:'visible',timeout:5000});
      assert.ok(t.page.url().includes(`/${game}/`),'存檔失敗時應留在遊戲頁');
      assert.equal(t.saves.length,0,'還沒有存好的成績');
      assert.equal(await t.page.evaluate(()=>window.WebGameRuntime.paused),true,'提示開著時遊戲維持暫停');
      // 再試一次仍失敗：提示留著。
      const before=failed.length;await box.getByRole('button',{name:'再試一次',exact:true}).click();
      await until(t,()=>failed.length===before+saveCount,'再試一次應重送');
      await box.getByRole('button',{name:'再試一次',exact:true}).waitFor({state:'visible',timeout:2000});
      allow=true;
      await Promise.all([t.page.waitForURL('**/Select/index.html',{timeout:5000}),box.getByRole('button',{name:'再試一次',exact:true}).click()]);
      assert.deepEqual(stages(t),Array(saveCount).fill(3),'重試成功後存到第 3 關');
      for(const save of t.saves){
        const original=failed.find(f=>f.data.caseId===save.data.caseId);
        assert.equal(save.data.submissionId,original.data.submissionId,'重送沿用同一個 submissionId');
      }
      assert.deepEqual(t.dialogs,[],'不得出現瀏覽器原生對話框');
    }finally{await t.close();}
  });
  // 後端一直不回應：10 秒逾時後出現提示，不會卡在按鈕都停用的畫面；可以放棄這次成績離開。
  test(`leave ${game} 中場回大廳時後端沒回應：10 秒後提示，可放棄離開`, async ({ gamePage }) => {
    const t=await gamePage(game);const gate=[];const sent=[];try{
      await t.context.route('**/sessions',async route=>{
        if(route.request().method()!=='POST')return route.fallback();
        sent.push(1);await new Promise(r=>gate.push(r));await route.abort().catch(()=>{});
      });
      await t.toMidBreak();await until(t,()=>sent.length===saveCount,'中場應自動送第 3 關');
      await t.page.click(lobby);await t.advance(5000);
      const box=t.page.getByRole('alertdialog',{name:'成績還沒存好'});
      assert.equal(await box.isVisible(),false,'10 秒內還在等後端');
      assert.ok(t.page.url().includes(`/${game}/`));
      await t.advance(5200);await box.waitFor({state:'visible',timeout:5000});
      await Promise.all([t.page.waitForURL('**/Select/index.html',{timeout:5000}),box.getByRole('button',{name:'先離開，之後補送',exact:true}).click()]);
      assert.equal(t.saves.length,0,'放棄時沒有存到成績');
      assert.deepEqual(t.dialogs,[],'不得出現瀏覽器原生對話框');
    }finally{gate.forEach(r=>r());await t.close();}
  });
  // 打完六關成績送失敗，按「再玩一次」不能直接開新局把這一局丟掉。
  test(`flow ${game} 第 6 關成績送失敗時按再玩一次：先提示，重試成功才開新局`, async ({ gamePage }) => {
    const t=await gamePage(game);let allow=true;const failed=[];try{
      await t.context.route('**/sessions',async route=>{
        if(route.request().method()!=='POST'||allow)return route.fallback();
        failed.push(JSON.parse(route.request().postData()||'{}'));
        return route.fulfill({status:500,contentType:'application/json',body:'{}'});
      });
      await t.toMidBreak();await t.page.click(next);await t.ready();
      allow=false;
      for(let level=4;level<=6;level++){await t.answer();await t.advance(60100);if(level<6){await t.page.click('.shared-stage-clear-btn');await t.ready();}}
      await t.page.locator('#result').waitFor({state:'visible',timeout:5000});
      await until(t,()=>failed.length===saveCount,'打完應自動送第 6 關');
      await t.page.click('#replay-btn');
      const box=t.page.getByRole('alertdialog',{name:'成績還沒存好'});
      await box.waitFor({state:'visible',timeout:5000});
      assert.equal(await t.page.locator('#result').isVisible(),true,'還沒存好不得開新局');
      allow=true;
      await box.getByRole('button',{name:'再試一次',exact:true}).click();
      await box.waitFor({state:'hidden',timeout:5000});
      await until(t,async()=>!(await t.page.locator('#result').isVisible()),'存好後應開新局');
      assert.deepEqual(stages(t).slice(-saveCount),Array(saveCount).fill(6),'第 6 關成績已存');
      assert.deepEqual(t.dialogs,[],'不得出現瀏覽器原生對話框');
    }finally{await t.close();}
  });
  test(`leave ${game} 確定離開後流程出錯留在頁面時遊戲恢復`, async ({ gamePage }) => {
    const t=await gamePage(game);try{
      await t.toMidBreak();await t.page.click(next);await t.ready();await t.startTimer();
      await t.page.evaluate(()=>{window.leaveTo=()=>{throw new Error('導頁失敗');};});
      await t.page.click('#leave-btn');await confirmBox(t).waitFor({state:'visible',timeout:2000});await go(t).click();
      await until(t,()=>t.saves.length===saveCount,'確定離開應送出第 3 關檢查點');await t.advance(200);
      assert.equal(await t.page.evaluate(()=>window.WebGameRuntime.paused),false,'沒有導頁時遊戲應恢復');
      assert.equal(await t.page.locator('#leave-btn').isEnabled(),true);
      await t.answer();assert.ok((await t.snapshot()).players.every(p=>p.score===4),'恢復後應可繼續作答');
    }finally{await t.close();}
  });
  test(`images ${game} 讀不到 CSV 時預設第 1 關不會出現魚`, async ({ gamePage }) => {
    const t=await gamePage(game,{noCsv:true});try{
      await t.ready();
      const r=await t.page.evaluate(()=>{const seen=new Set();for(let i=0;i<500;i++){const q=makeQuestion(1,i);seen.add(q.leftItem);seen.add(q.rightItem);}return {usingDefault:stageRules===DEFAULT_STAGE_RULES,seen:[...seen],preload:levelItemIds(1)};});
      assert.ok(r.usingDefault,'應使用預設題目');
      assert.ok(!r.seen.includes('fish'),`「可以吃的食物」不得以魚當錯誤選項：${r.seen}`);assert.ok(!r.preload.includes('fish'));
    }finally{await t.close();}
  });
  test(`images ${game} 讀不到 CSV 時預設第 4 關「下雨時用的」不會出現雨靴`, async ({ gamePage }) => {
    const t=await gamePage(game,{noCsv:true});try{
      await t.ready();
      const r=await t.page.evaluate(()=>{const seen=new Set();for(let i=0;i<500;i++){const q=makeQuestion(4,i);seen.add(q.leftItem);seen.add(q.rightItem);}return {usingDefault:stageRules===DEFAULT_STAGE_RULES,prompt:stageRules[3].prompt,seen:[...seen],preload:levelItemIds(4)};});
      assert.ok(r.usingDefault,'應使用預設題目');assert.match(r.prompt,/下雨時用的/);
      assert.ok(r.seen.includes('umbrella'),`正確選項應是雨傘：${r.seen}`);
      assert.ok(!r.seen.includes('boot'),`「下雨時用的」不得以雨靴當錯誤選項：${r.seen}`);assert.ok(!r.preload.includes('boot'));
    }finally{await t.close();}
  });
}
