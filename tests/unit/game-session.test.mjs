import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';
import { webGameTimers } from '../support/timers.mjs';

// WebGameAuth.players()（require-student.js）裡 game-session.js 用到的欄位。
const SINGLE = [{ slot: 1, token: 'one', studentKey: 'G9_S99', grade: 'G9', caseId: 'S99', school: 'TEST', currentDay: 3 }];
const DOUBLE = [...SINGLE, { slot: 2, token: 'two', studentKey: 'G8_S88', grade: 'G8', caseId: 'S88', school: 'TEST', currentDay: 3 }];

const firstHalf = (overrides = {}) => ({
  gameType: 'EFT', mode: 'single', currentDay: 3, stats: { stage: 3 }, ...overrides,
});

/**
 * 載入 api.js 與 game-session.js。reports[studentKey] 是 /report 的回應：
 * 陣列當成 records；物件可指定 { status }、{ body }（原樣字串）或 { hang: true }（永遠不回）。
 * timers 收集注入的原生計時器（WebGameTimers.setTimeout），測試自己決定何時觸發逾時。
 * 回傳的 startStage(gameId, mode) 是那款遊戲、那個模式的一局查到的起始關。
 */
function load({ players = SINGLE, reports = {}, outbox = { settled: async () => {} } } = {}) {
  const calls = [];
  const timers = [];
  const window = {
    location: { hostname: 'localhost', protocol: 'http:', pathname: '/app/EFT/single.html', origin: 'http://localhost:5001' },
    WebGameAuth: { players: () => players },
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimeout,
  };
  window.WebGameTimers = webGameTimers({ setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; }, clearTimeout() {} });
  window.WebGameOutbox = outbox;
  const fetch = async (url, opts) => {
    calls.push({ url, headers: opts && opts.headers });
    const key = decodeURIComponent(url.split('?')[0].split('/')[3]);
    const report = reports[key] ?? [];
    if (report instanceof Error) throw report;
    if (report.hang) return new Promise(() => {});
    const status = report.status ?? 200;
    const body = report.body ?? JSON.stringify(Array.isArray(report) ? { records: report } : {});
    return { status, ok: status >= 200 && status < 300, json: async () => JSON.parse(body) };
  };
  const context = vm.createContext({ window, fetch, AbortController });
  vm.runInContext(fs.readFileSync(`${SITE_ROOT}/shared/api.js`, 'utf8'), context);
  vm.runInContext(fs.readFileSync(`${SITE_ROOT}/shared/game-session.js`, 'utf8'), context);
  const startStage = (gameId, mode) => window.WebGameSession.create({ gameId, mode }).startStage();
  return { window, Session: window.WebGameSession, startStage, calls, timers };
}

const single = 'single';
const double = 'double';

test('同一個課次、同模式只有一列 stage 3 → 從第 4 關開始', async () => {
  const { startStage, calls } = load({ reports: { G9_S99: [firstHalf()] } });
  assert.equal(await startStage('EFT', single), 4);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/students/G9_S99/report?school=TEST');
  assert.equal(calls[0].headers.Authorization, 'Bearer one');
});

test('前半玩了兩次也算只完成前半', async () => {
  const { startStage } = load({ reports: { G9_S99: [firstHalf(), firstHalf()] } });
  assert.equal(await startStage('EFT', single), 4);
});

test('同一個課次已有 stage 4 以上（含 100%）→ 從第 1 關開始', async () => {
  for (const stage of [4, 5, 6]) {
    const { startStage } = load({ reports: { G9_S99: [firstHalf(), firstHalf({ stats: { stage } })] } });
    assert.equal(await startStage('EFT', single), 1, `stage ${stage}`);
  }
});

test('沒有 stage 的紀錄和選遊戲頁一樣當成已完成 → 從第 1 關開始', async () => {
  const { startStage } = load({ reports: { G9_S99: [firstHalf(), firstHalf({ stats: {} })] } });
  assert.equal(await startStage('EFT', single), 1);
});

test('只有 stage 1、2 → 從第 1 關開始', async () => {
  const { startStage } = load({ reports: { G9_S99: [firstHalf({ stats: { stage: 2 } })] } });
  assert.equal(await startStage('EFT', single), 1);
});

test('只有別的課次、別的模式、別的遊戲的 stage 3 → 從第 1 關開始', async () => {
  for (const other of [{ currentDay: 2 }, { mode: 'double' }, { gameType: 'DAT' }]) {
    const { startStage } = load({ reports: { G9_S99: [firstHalf(other)] } });
    assert.equal(await startStage('EFT', single), 1, JSON.stringify(other));
  }
});

test('指令出擊的代號是 IM', async () => {
  const { startStage } = load({ reports: { G9_S99: [firstHalf({ gameType: 'IM' })] } });
  assert.equal(await startStage('IM', single), 4);
});

test('雙人兩位都只完成前半 → 從第 4 關開始，各用自己的 token', async () => {
  const mine = firstHalf({ mode: 'double' });
  const { startStage, calls } = load({ players: DOUBLE, reports: { G9_S99: [mine], G8_S88: [mine] } });
  assert.equal(await startStage('EFT', double), 4);
  const auth = Object.fromEntries(calls.map((call) => [call.url.split('?')[0].split('/')[3], call.headers.Authorization]));
  assert.deepEqual(auth, { G9_S99: 'Bearer one', G8_S88: 'Bearer two' });
});

test('雙人只有一位只完成前半 → 從第 1 關開始', async () => {
  const mine = firstHalf({ mode: 'double' });
  const { startStage } = load({ players: DOUBLE, reports: { G9_S99: [mine], G8_S88: [] } });
  assert.equal(await startStage('EFT', double), 1);
});

test('讀取失敗、HTTP 錯誤、JSON 損壞、沒有 records → 從第 1 關開始', async () => {
  for (const report of [new TypeError('Failed to fetch'), { status: 500 }, { status: 401 }, { body: '{' }, { body: '{}' }]) {
    const { startStage } = load({ reports: { G9_S99: report } });
    assert.equal(await startStage('EFT', single), 1, String(report.status ?? report.body ?? report));
  }
});

test('這個 slot 沒有登入的學生 → 不讀報表，從第 1 關開始', async () => {
  const { startStage, calls } = load({ players: [], reports: { G9_S99: [firstHalf()] } });
  assert.equal(await startStage('EFT', single), 1);
  assert.equal(calls.length, 0);
});

test('超過 5 秒沒回應 → 從第 1 關開始，用不受暫停影響的計時器', async () => {
  const { startStage, timers } = load({ reports: { G9_S99: { hang: true } } });
  const result = startStage('EFT', single);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 5000);
  timers[0].fn();
  assert.equal(await result, 1);
});

// #150：載入時的補送（score-outbox.js）和查報表賽跑。第 3 關的成績還在這台電腦、正在補送時，
// 先查報表會查到補送前的結果，從第 1 關開始，前半又多一列。補送結束（最多 3 秒）才查。

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('等補送結束才查報表', async () => {
  const resent = deferred();
  const { startStage, calls } = load({
    reports: { G9_S99: [firstHalf()] },
    outbox: { settled: () => resent.promise },
  });
  const result = startStage('EFT', single);
  await tick();
  assert.equal(calls.length, 0);
  resent.resolve();
  assert.equal(await result, 4);
  assert.equal(calls.length, 1);
});

// --- 這一局的識別、成績信封與存檔點（五款遊戲共用，規則見 shared/README.md「中場、離開與後半」） ---

/**
 * 開一局。progress[index] 是那位玩家打完幾關；saved[index] 給 false 時那位的成績存不進去。
 * posts 收集送出的成績（{ payload, opts }），ids 是依序發出的 submissionId。
 */
function play({ mode = 'single', progress = [0], saved = [], finished } = {}) {
  const posts = [];
  const ids = [];
  const { window, Session } = load({ players: mode === 'double' ? DOUBLE : SINGLE });
  window.WebGameApi.newSubmissionId = () => { ids.push(`play-${ids.length + 1}`); return ids.at(-1); };
  window.WebGameOutbox.submit = async (payload, opts) => {
    posts.push({ payload, opts });
    return saved[opts.player - 1] !== false;
  };
  const session = Session.create({
    gameId: 'EFT',
    lessonId: '1140908_EFT',
    mode,
    completedStages: (index) => progress[index],
    finished,
    result: (index, stage) => ({ startTime: 1000, endTime: 2000 + index, stats: { stage } }),
  });
  return { window, session, posts, ids, progress };
}

const stagesSent = (posts) => posts.map(({ payload, opts }) => [opts.player, payload.data.stats[0].value]);

test('每局 6 關，第 3 關後中場', () => {
  const { Session } = load();
  assert.equal(Session.STAGE_COUNT, 6);
  assert.equal(Session.MID_STAGE, 3);
});

test('save：成績掛在那位學生名下，帶這一局的 submissionId、模式與遊戲自己的內容', async () => {
  const { session, posts } = play({ mode: 'double', progress: [3, 3] });
  session.begin();
  assert.equal(await session.save(1, 3), true);
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [{
    payload: {
      lessonId: '1140908_EFT',
      data: {
        grade: 'G8', school: 'TEST', caseId: 'S88', currentDay: 3,
        mode: 'double', submissionId: 'play-1',
        startTime: 1000, endTime: 2001, stats: [{ apiname: 'EFT_stage', value: 3 }],
      },
    },
    opts: { player: 2 },
  }]);
});

test('begin：每一局一個新的 submissionId，同一局的每筆成績共用', async () => {
  const { session, posts } = play({ mode: 'double', progress: [6, 6] });
  session.begin();
  await session.saveAll(3);
  await session.saveAll(6);
  session.begin();
  await session.saveAll(6);
  assert.deepEqual(posts.map(({ payload }) => payload.data.submissionId),
    ['play-1', 'play-1', 'play-1', 'play-1', 'play-2', 'play-2']);
});

test('firstStage：這一局從第幾關開始，沒指定是第 1 關', () => {
  const { session } = play();
  session.begin();
  assert.equal(session.firstStage, 1);
  session.begin(4);
  assert.equal(session.firstStage, 4);
});

test('saveAll：每位玩家都存好才回 true', async () => {
  const fine = play({ mode: 'double' });
  fine.session.begin();
  assert.equal(await fine.session.saveAll(3), true);
  assert.deepEqual(stagesSent(fine.posts), [[1, 3], [2, 3]]);

  const broken = play({ mode: 'double', saved: [true, false] });
  broken.session.begin();
  assert.equal(await broken.session.saveAll(3), false);
});

test('存檔點：還沒到中場什麼都不送', async () => {
  for (const completed of [0, 1, 2]) {
    const { session, posts } = play({ progress: [completed] });
    session.begin();
    assert.equal(await session.saveCheckpoints(), true, `打完 ${completed} 關`);
    assert.deepEqual(posts, []);
  }
});

test('存檔點：過了中場存第 3 關，打完六關存第 6 關', async () => {
  for (const [completed, stage] of [[3, 3], [4, 3], [5, 3], [6, 6]]) {
    const { session, posts } = play({ progress: [completed] });
    session.begin();
    assert.equal(await session.saveCheckpoints(), true);
    assert.deepEqual(stagesSent(posts), [[1, stage]], `打完 ${completed} 關`);
  }
});

test('存檔點：從第 4 關開始的一局沒有自己的第 3 關，第 4、5 關離開什麼都不送', async () => {
  for (const [completed, sent] of [[3, []], [4, []], [5, []], [6, [[1, 6]]]]) {
    const { session, posts } = play({ progress: [completed] });
    session.begin(4);
    assert.equal(await session.saveCheckpoints(), true);
    assert.deepEqual(stagesSent(posts), sent, `打完 ${completed} 關`);
  }
});

test('存檔點：雙人各存自己到得了的那一關，有一位沒存好就回 false', async () => {
  const { session, posts } = play({ mode: 'double', progress: [6, 4] });
  session.begin();
  assert.equal(await session.saveCheckpoints(), true);
  assert.deepEqual(stagesSent(posts), [[1, 6], [2, 3]]);

  const broken = play({ mode: 'double', progress: [2, 3], saved: [true, false] });
  broken.session.begin();
  assert.equal(await broken.session.saveCheckpoints(), false);
  assert.deepEqual(stagesSent(broken.posts), [[2, 3]]);
});

test('存檔點：遊戲自己說打完了（賽道攔截時間到）就存打完的那一關，不必是第 6 關', async () => {
  const { session, posts, progress } = play({ progress: [2], finished: () => true });
  session.begin();
  assert.equal(await session.saveCheckpoints(), true);
  assert.deepEqual(stagesSent(posts), [[1, 2]]);

  const unfinished = play({ progress: [5], finished: () => false });
  unfinished.session.begin();
  await unfinished.session.saveCheckpoints();
  assert.deepEqual(stagesSent(unfinished.posts), [[1, 3]]);
  assert.equal(progress.length, 1);
});

test('exit：存好存檔點才離開；leave 先問，取消就什麼都不做', async () => {
  const { window, session, posts } = play({ progress: [3] });
  const exits = [];
  window.saveAndExit = async (save) => { exits.push(await save()); };
  session.begin();

  window.confirmLeave = async () => false;
  await session.leave();
  assert.deepEqual([exits, posts], [[], []]);

  window.confirmLeave = async () => true;
  await session.leave();
  assert.deepEqual(exits, [true]);
  assert.deepEqual(stagesSent(posts), [[1, 3]]);

  await session.exit();
  assert.deepEqual(exits, [true, true]);
});

test('saveBeforeReplay：再玩一次之前先存上一局的存檔點', async () => {
  const { window, session, posts } = play({ progress: [6] });
  let asked = 0;
  window.saveBeforeReplay = async (save) => { asked += 1; return save(); };
  session.begin();
  assert.equal(await session.saveBeforeReplay(), true);
  assert.equal(asked, 1);
  assert.deepEqual(stagesSent(posts), [[1, 6]]);
});

test('intermission：第 3 關後是中場休息（可以回大廳），其他關是過關畫面', async () => {
  const { window, session } = play({ progress: [3] });
  const shown = [];
  window.showStageClear = async (stage) => { shown.push(['clear', stage]); };
  window.showMidBreak = async (exit) => { shown.push(['break', exit === session.exit]); };
  for (const stage of [1, 2, 3, 4, 5]) await session.intermission(stage);
  assert.deepEqual(shown, [['clear', 1], ['clear', 2], ['break', true], ['clear', 4], ['clear', 5]]);
});

test('save：各關正確率轉成逗號分隔、到小數 4 位；沒玩的關卡略過，0 保留；其他欄位原樣送', async () => {
  const { window, Session } = load();
  const sent = [];
  window.WebGameApi.newSubmissionId = () => 'play';
  window.WebGameOutbox.submit = async (payload) => { sent.push(payload.data.stats); return true; };
  const send = async (stats) => {
    const session = Session.create({ gameId: 'DAT', lessonId: 'L', mode: 'single', completedStages: () => 6, result: () => ({ stats }) });
    session.begin();
    await session.save(0, 6);
    return Object.fromEntries(sent.at(-1).map(({ apiname, value }) => [apiname, value]));
  };
  const secondHalf = [];
  secondHalf[3] = 0;
  secondHalf[4] = 1 / 3;
  secondHalf[5] = 1;
  // 遊戲複製陣列後，空位會變成 undefined；兩種都要略過。
  assert.equal((await send({ levelAccuracy: secondHalf })).DAT_levelAccuracy, '0,0.3333,1');
  assert.equal((await send({ levelAccuracy: [...secondHalf] })).DAT_levelAccuracy, '0,0.3333,1');
  assert.deepEqual(await send({ accuracy: 1 / 3, avgReactionMs: null, levelsPlayed: '4,5,6' }),
    { DAT_accuracy: 1 / 3, DAT_avgReactionMs: null, DAT_levelsPlayed: '4,5,6' });
});
