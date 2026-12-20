// 勇闖迷宮瀏覽器測試共用工具。測試操作實際頁面；靜態檔、登入、成績票與成績由假後端（tests/support/server.mjs）回應。
// 攔截：外部請求一律停止；可模擬讀不到 CSV、圖片請求停滯。圖片 404、解碼失敗等情況由各測試另外攔截。
// 假時鐘用於重現截止時間、動畫競態、圖片逾時與畫面暫停；PNG 載入和 SVG 解碼仍使用瀏覽器。
/* global players, startLevelTimer, state -- TGame 頁面的頂層變數與函式，在 page.evaluate 裡讀 */
import assert from 'node:assert/strict';
import { test as base } from '@playwright/test';
import { STUDENT, DOUBLE, storeSession, mockReport, checkTicket } from '../support/helpers.mjs';

export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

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

// report：{ [studentKey]: records }。有給才設登入的 student{n}_key 並模擬 /report（後半功能用）；沒給就照舊從第 1 關開始。
// 雙人時第 2 位玩家是 DOUBLE 的 student2；saves 只記假後端收下的成績（帶本人這一局的票）。
async function gamePage(browser, origin, game, { stall = false, width = 1440, height = 810, noCsv = false, report = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();const saves = [], errors = [], held = [], dialogs = [], badTickets = [];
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
    if (noCsv && url.pathname.endsWith('.csv')) return route.fulfill({ status: 404, body: '' });
    if (stall && url.pathname.includes('/img/items/')) {
      await new Promise(resolve => held.push(resolve));return route.abort().catch(() => {});
    }
    return route.continue();
  });
  // 報表要在上面的攔截之後註冊才會先處理（route.continue() 不會再交給先註冊的 route）。
  if (report) await mockReport(context, report);
  const session = game === 'TGame_double' ? DOUBLE : STUDENT;
  // 沒給 report 時不帶學生編號，遊戲不查報表（同原本的測試）。
  await storeSession(page, report ? session : Object.fromEntries(Object.entries(session).filter(([key]) => !/^student\d_key$/.test(key))));
  await page.addInitScript(() => {
    let seed=12345;Math.random=()=>((seed=(seed*1664525+1013904223)>>>0)/4294967296);
  });
  // 安裝後假時鐘會跟著真實時間走，偶爾已超過 Node 端的 new Date()；暫停點往後留 1 秒，避免「Cannot fast-forward to the past」。
  await page.clock.install();await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.goto(`${origin}/${game}/index.html`, { waitUntil: 'domcontentloaded' });
  // 先完成登入與遊戲腳本載入，再快轉假時鐘，避免誤觸驗證的五秒逾時。
  await page.waitForFunction(g => window.WebGameAuth?.active && (g === 'TGame_single'
    ? typeof state !== 'undefined' : typeof players !== 'undefined'), game);
  const snapshot = () => page.evaluate(g => {
    const s = g === 'TGame_single' ? state : session;const ps=g==='TGame_single'?[state]:[players.p1,players.p2];
    return { level:s.level,playing:s.playing,paused:!!s.paused,timerStarted:s.timerStarted,remaining:g==='TGame_single'?s.remaining:Math.max(0,Math.ceil(((s.paused?s.pausedRemainingMs:s.levelDeadline-Date.now()))/1000)),players:ps.map(p=>({busy:p.busy,seq:p.questionSeq,score:p.score,answers:p.answers.map(a=>({...a}))})) };
  }, game);
  const advance = async ms => { await page.clock.runFor(ms);await new Promise(r=>setTimeout(r,20)); };
  const ready = async () => {
    for(let i=0;i<100;i++){
      const yes=await page.evaluate(g=>{
        const s=g==='TGame_single'?(typeof state==='undefined'?null:state):(typeof session==='undefined'?null:session);
        if(!s)return false;
        const ps=g==='TGame_single'?[state]:[players.p1,players.p2];
        return s.playing&&ps.every(p=>p.ready)&&[...document.querySelectorAll('.item')].every(i=>i.getAttribute('src')&&i.complete&&i.naturalWidth);
      },game);
      if(yes)return;await advance(100);
    }
    throw new Error(`題目未完成準備 ${page.url()} ${errors.join(' | ')}`);
  };
  const answer = async ({ repeat=false }={}) => {
    const keys = await page.evaluate(g=>g==='TGame_single'?[state.currentQuestion.correct==='left'?'a':'d']:[players.p1.currentQuestion.correct==='left'?'a':'d',players.p2.currentQuestion.correct==='left'?'ArrowLeft':'ArrowRight'],game);
    await page.evaluate(({keys,repeat})=>keys.forEach(key=>document.dispatchEvent(new KeyboardEvent('keydown',{key,code:key==='a'?'KeyA':key==='d'?'KeyD':key,repeat,bubbles:true}))),{keys,repeat});
  };
  const resize=async(size)=>{await page.setViewportSize(size);await page.evaluate(()=>window.dispatchEvent(new Event('resize')));};
  const close=async()=>{held.forEach(resolve=>resolve());await context.close();assert.deepEqual(errors,[], '頁面不得發生 JS 錯誤');};
  // 打完前三關停在中場休息
  const toMidBreak = async () => {
    await ready();for(let level=1;level<=3;level++){await answer();await advance(60100);if(level<3){await page.click('.shared-stage-clear-btn');await ready();}}
  };
  // 雙人要有人按鍵才開始倒數，按鍵前的等待不算反應時間；量暫停扣除時先開始計時
  const startTimer = async () => { if (game === 'TGame_double') await page.evaluate(() => startLevelTimer()); };
  return { page,context,saves,errors,dialogs,badTickets,ready,answer,snapshot,advance,resize,close,toMidBreak,startTimer };
}

// 等待頁面內非同步動作（例如存檔請求）完成；假時鐘一併往前推。
export async function until(t,check,message){for(let i=0;i<100;i++){if(await check())return;await t.advance(50);}throw new Error(message);}

export { STUDENT, DOUBLE, firstHalfRecord } from '../support/helpers.mjs';
