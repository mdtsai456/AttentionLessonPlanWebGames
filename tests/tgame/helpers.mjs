// 勇闖迷宮瀏覽器測試共用工具。測試操作實際頁面；靜態檔、登入、成績票與成績由假後端（tests/support/server.mjs）回應。
// 攔截：外部請求一律停止；可指定題庫（CSV）怎麼回、模擬圖片請求停滯。圖片 404、解碼失敗等情況由各測試另外攔截。
// 假時鐘用於重現截止時間、動畫競態、圖片逾時與畫面暫停；PNG 載入和 SVG 解碼仍使用瀏覽器。
import assert from 'node:assert/strict';
import { test as base } from '@playwright/test';
import { STUDENT, DOUBLE, gamePlayers, storeSession, mockReport, checkTicket } from '../support/helpers.mjs';


const KEYS = [{ left: 'KeyA', right: 'KeyD' }, { left: 'ArrowLeft', right: 'ArrowRight' }];

/** test.extend：gamePage(game, opts) 開一局遊戲（見下方 gamePage）；測試結束時檢查每筆成績都帶本人這一局的票。 */
export const test = base.extend({
  gamePage: async ({ browser, baseURL }, use) => {
    const origin = new URL(baseURL).origin;
    const pages = [];
    await use(async (game, opts) => {
      const t = await gamePage(browser, origin, game, opts);
      pages.push(t);
      return t;
    });
    for (const t of pages) assert.deepEqual(t.badTickets, [], '成績都要帶本人這一局的成績票');
  },
});

/**
 * 測試用的題庫：六個主題照檔案順序就是第 1～6 關（剛好 6 個時不洗牌），物品都有圖檔。
 * 白飯、麵包沒有用到，留給 setRule 當「還沒要過圖」的物品。
 */
export const TEST_CSV = ['主題,主題描述,類型,項目1',
  ...[['蘋果', '鉛筆'], ['香蕉', '鞋子'], ['雞蛋', '課本'], ['青菜', '玩具車'], ['地瓜', '籃球'], ['剪刀', '陀螺']]
    .flatMap(([correct, wrong], index) => [`測試主題${index + 1},測試主題${index + 1},正確,${correct}`, `測試主題${index + 1},測試主題${index + 1},錯誤,${wrong}`]),
].join('\n');

// csv：題庫怎麼回。沒給就用 repo 裡真的那一份；給字串就回那份內容；給函式 (第幾次請求) => 字串、HTTP 狀態碼或 'abort'（斷線）、'stall'（卡住）。
// report：{ [studentKey]: records }。有給才模擬 /report（後半功能用）；沒給就從第 1 關開始。
// 雙人時第 2 位玩家是 DOUBLE 的 student2；saves 只記假後端收下的成績（帶本人這一局的票）。
async function gamePage(browser, origin, game, { stall = false, noItems = false, flakyItems = false, width = 1440, height = 810, csv = null, report = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();const saves = [], errors = [], held = [], dialogs = [], badTickets = [], itemCounts = new Map();let csvCount = 0;
  page.on('pageerror', e => errors.push(String(e)));
  // 離開改在頁面內確認；任何瀏覽器原生對話框都記下來，測試會檢查應為空。
  page.on('dialog', d => { dialogs.push(d.type()); void d.accept(); });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST' && url.pathname === '/api/sessions') {
      const body = JSON.parse(route.request().postData() || '{}');
      checkTicket(body, badTickets);
      if (!badTickets.includes(body)) saves.push(body);
      return route.continue();
    }
    if (url.origin !== origin) return route.abort();
    if (url.pathname.endsWith('.csv')) {
      csvCount += 1;
      const reply = typeof csv === 'function' ? csv(csvCount) : csv;
      if (reply === 'stall') return; // 連線卡住：不回應也不斷線
      if (reply === 'abort') return route.abort('connectionfailed');
      if (typeof reply === 'number') return route.fulfill({ status: reply, body: '' });
      if (typeof reply === 'string') return route.fulfill({ status: 200, contentType: 'text/csv; charset=utf-8', body: reply });
    }
    if (noItems && url.pathname.includes('/img/items/')) return route.fulfill({ status: 404, body: '' });
    // 每張物品圖被要了幾次（itemRequests）。flakyItems：第一次請求失敗（網路一時不穩），之後正常。
    if (url.pathname.includes('/img/items/')) {
      const count = (itemCounts.get(url.pathname) ?? 0) + 1;
      itemCounts.set(url.pathname, count);
      if (flakyItems && count === 1) return route.abort('connectionfailed');
    }
    if (stall && url.pathname.includes('/img/items/')) {
      await new Promise(resolve => held.push(resolve));return route.continue().catch(() => {});
    }
    return route.continue();
  });
  // 報表要在上面的攔截之後註冊才會先處理（route.continue() 不會再交給先註冊的 route）。
  if (report) await mockReport(context, report);
  // 學生編號由 /auth/me 給（#186），遊戲一定會查報表；沒給 report 時假後端回空的，從第 1 關開始。
  await storeSession(page, game === 'double' ? DOUBLE : STUDENT);
  await page.addInitScript(() => {
    let seed=12345;Math.random=()=>((seed=(seed*1664525+1013904223)>>>0)/4294967296);
  });
  // 安裝後假時鐘會跟著真實時間走，偶爾已超過 Node 端的 new Date()；暫停點往後留 1 秒，避免「Cannot fast-forward to the past」。
  await page.clock.install();await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.goto(`${origin}/TGame/${game}.html`, { waitUntil: 'domcontentloaded' });
  // 先完成登入與遊戲腳本載入，再快轉假時鐘，避免誤觸驗證的五秒逾時。
  await page.waitForFunction(() => window.WebGameAuth?.active);
  const players = await gamePlayers(page);
  // level、playing、paused、seconds 兩位玩家相同；其餘是各自的題目與作答。
  const snapshot = async () => {
    const states = await players.evaluate((all) => all.map((player) => player.getState()));
    const { level, playing, paused, seconds } = states[0];
    return { level, playing, paused, seconds, players: states };
  };
  const advance = async ms => { await page.clock.runFor(ms);await new Promise(r=>setTimeout(r,20)); };
  const ready = async () => {
    for(let i=0;i<100;i++){
      // 開局停在「第 N 關・開始」；過關畫面同一個按鈕寫的是「繼續」，由各測試自己按。
      await page.evaluate(()=>{const button=document.querySelector('#stage-clear:not([hidden]) button');if(button?.textContent==='開始')button.click();});
      const {playing,players:ps}=await snapshot();
      const yes=playing&&ps.every(p=>p.ready)&&await page.evaluate(()=>[...document.querySelectorAll('.item')].every(i=>i.getAttribute('src')&&i.complete&&i.naturalWidth));
      if(yes)return;await advance(100);
    }
    throw new Error(`題目未完成準備 ${page.url()} ${errors.join(' | ')}`);
  };
  // 每位玩家按下正確（wrong：錯誤）的那一邊。only：只有第幾位按。
  const answer = async ({ repeat=false, wrong=false, only }={}) => {
    const codes=(await snapshot()).players.map(({question},i)=>KEYS[i][(question.correct==='left')!==wrong?'left':'right']);
    await page.evaluate(({codes,repeat})=>codes.forEach(code=>document.dispatchEvent(new KeyboardEvent('keydown',{code,repeat,bubbles:true}))),{codes:only===undefined?codes:[codes[only]],repeat});
  };
  const resize=async(size)=>{await page.setViewportSize(size);await page.evaluate(()=>window.dispatchEvent(new Event('resize')));};
  const close=async()=>{held.forEach(resolve=>resolve());await context.close();assert.deepEqual(errors,[], '頁面不得發生 JS 錯誤');};
  // 打完前三關停在中場休息
  const toMidBreak = async () => {
    await ready();for(let level=1;level<=3;level++){await answer();await advance(60100);if(level<3){await page.click('#stage-continue');await ready();}}
  };
  // 暫停畫面按「繼續」，等遊戲真的恢復才回來。恢復前要等題目圖解碼（真實時間）；這時就快轉假時鐘，
  // 機器慢時解碼會輸給 0.3 秒的換圖期限，那段時間不算進反應時間，量到的就少一截（CI 上遇過）。
  const resume = async () => {
    await page.getByRole('button',{name:'繼續',exact:true}).click();
    for(let i=0;i<250&&(await snapshot()).paused;i++)await new Promise(r=>setTimeout(r,20));
    assert.equal((await snapshot()).paused,false,'按「繼續」後遊戲要恢復');
  };
  /** 這個物品的圖被要了幾次。 */
  const itemRequests = (id) => itemCounts.get(`/TGame/img/items/${encodeURIComponent(id)}.webp`) ?? 0;
  // stall 攔住的物品圖放行。
  const release = () => { stall = false; held.splice(0).forEach(resolve => resolve()); };
  return { page,context,players,saves,errors,dialogs,badTickets,ready,answer,snapshot,advance,resize,close,toMidBreak,release,resume,itemRequests,csvRequests:()=>csvCount };
}

// 換掉某一關的題目，下一題起生效；「再玩一次」重抽後還在。要用 TEST_CSV 開局：六關各是一個主題，改一關不會動到別關。
export const setRule = (t, stage, rule) => t.players.evaluate((players, { stage, rule }) => {
  Object.assign(players[0].getState().stageRules[stage - 1], rule);
}, { stage, rule });
export const setFirstRule = (t, rule) => setRule(t, 1, rule);

// 等待頁面內非同步動作（例如存檔請求）完成；假時鐘一併往前推。
export async function until(t,check,message){for(let i=0;i<100;i++){if(await check())return;await t.advance(50);}throw new Error(message);}

export { PLAYER1, PLAYER2, firstHalfRecord } from '../support/helpers.mjs';
