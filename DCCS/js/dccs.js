// 一局賽道攔截的流程：載入、關卡提示、賽道、中場、離開、存檔與結算。
// 單人一位玩家、雙人兩位，走同一條路：一個迴圈推進每位玩家的賽道，提示畫面、時間與進度整局共用一份。
// 起始關、存檔點與離開五款遊戲共用（shared/game-session.js）。

import { CONFIG } from './config.js';
import { loadAssets } from './core/assets.js';
import { createInput } from './core/input.js';
import { startLoop } from './core/loop.js';
import { markDebugSession, readSeedOverride, readSessionSecondsOverride } from './debugParams.js';
import { createStats } from './game/stats.js';
import { Track } from './game/track.js';
import { createCanvas } from './render/canvas.js';
import { createHud } from './render/hud.js';
import { createScreens } from './ui/screens.js';

// 網址一律相對頁面，不要寫死以 / 開頭的路徑：遊戲可能掛在子目錄下。也不用 import.meta.url：
// 正式站的模組網址多一段版號（backend/main.py），相對它的圖片網址會和頁面先抓的（data-images）不同，同一張抓兩次。
const BASE_URL = new URL('./', document.baseURI).href;
const { MID_STAGE } = window.WebGameSession;

function createRng(seed) {
  let t = seed >>> 0;

  return function rng() {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 開始一局。學生是登入的那幾位（WebGameAuth.players()），順序和 sides 相同。
 * @param {{mode: 'single'|'double', root: HTMLElement, sides: Array<{
 *   container: HTMLElement, bindings: object, who?: string, progressSide?: 'left'|'right'}>}} options
 *   root：提示畫面蓋住的範圍。sides：每位玩家的畫面位置、按鍵，與資訊列的名稱、進度條的位置（後兩項見 createHud）。
 */
export async function startGame({ mode, root, sides }) {
  // 第幾天是登入時填的，Home 不讓沒填的人登入；缺了就回登入頁，不猜（#198）。
  if (window.WebGameAuth.players().some((student) => !student.currentDay)) {
    window.leaveTo('../Home/index.html');
    return;
  }

  const sessionSecondsOverride = readSessionSecondsOverride();
  if (sessionSecondsOverride !== null) markDebugSession(sessionSecondsOverride);
  const sessionSeconds = sessionSecondsOverride ?? CONFIG.SESSION_SECONDS;
  const seed = readSeedOverride() ?? Date.now();

  const screens = createScreens(root);
  const leaveButton = document.getElementById('leave-btn');
  const canvases = sides.map(({ container }) => createCanvas(container));
  const stats = sides.map(() => createStats());

  // 遊戲時鐘（WebGameRuntime.now()，暫停時停住）：開始的當下，與每關結束的當下（關卡序號 → 時鐘）。
  let startedAt = 0;
  const levelEndedAt = new Map();
  let completedLevel = 0;
  let ended = false;
  // 賽道在前進。關卡提示、過關畫面與中場休息時為 false。
  let playing = false;

  // 逐題資料只在記憶體裡：從第一個關卡提示到打完，直接關分頁會先問。
  // 中場不算（第 3 關已經送出），送出期間由 WebGameOutbox.submit 自己問。
  let unsaved = false;
  window.guardUnload(() => unsaved);

  const session = window.WebGameSession.create({
    gameId: 'DCCS',
    lessonId: 'lesson_DCCS',
    mode,
    // 每位玩家在同一步換關，打完的關數相同。
    completedStages: () => completedLevel,
    // 時間到就結束，結束在哪一關就存哪一關。
    finished: () => ended,
    // 時間算到那一關結束，什麼時候組都一樣（#187）。
    result(index, level) {
      const { toWallTime } = window.WebGameRuntime;
      const endedAt = levelEndedAt.get(level);
      const { levelAccuracy, avgReactionMs, ...counts } = stats[index].summary(level);
      return {
        startTime: toWallTime(startedAt),
        endTime: toWallTime(endedAt),
        stats: {
          ...counts,
          duration: endedAt - startedAt,
          // 一題都沒結算、整局都沒轉過閥門時，這兩項不送。
          ...(levelAccuracy.length > 0 && { levelAccuracy }),
          ...(avgReactionMs !== null && { avgReactionMs }),
        },
      };
    },
  });

  // 同一個課次已完成前半（雙人要兩位都是）就從第 4 關開始；不會 reject。
  // 不在這裡等：先顯示載入畫面、綁好離開，查詢和載入關卡資料、圖片同時進行。
  const startLevelReady = session.startStage();

  // 雙人打完直接回選遊戲頁；按上一頁回到這裡時（bfcache），畫面還停在「正在送出成績」，沒有事會再發生，直接再回去。
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && ended && mode === 'double') window.leaveTo('../Select/index.html');
  });

  // 先問再存檔：取消時什麼都不送，遊戲照常繼續。確定後遊戲維持暫停到導頁。
  // 打完就不必再問。
  leaveButton.addEventListener('click', () => (ended ? session.exit() : session.leave()));

  /** 開局後出了預期外的錯。錯誤內容只記在主控台，畫面上給學生看得懂的下一步。 */
  function fail(error) {
    console.error(error);
    unsaved = false;
    screens.showError({ onBack: session.exit });
  }

  let assets;
  try {
    // 蓋在提示畫面（10）上、離開鈕（210）下面，載入時仍按得到離開。
    assets = await loadAssets(BASE_URL, { zIndex: 30 });
  } catch (error) {
    // 等待畫面已改成錯誤訊息與「重新載入」，這裡不開局；是哪個檔案記在主控台。
    console.error(error);
    return;
  }
  const { manifest, images } = assets;

  try {
    // 圖都好了、進度還沒查回來（最多再等幾秒）：畫面上要有東西。已經查到時不會閃一下。
    screens.showLoading();
    const startLevel = await startLevelReady;
    // 圖片載好才算開局：這時產生 submissionId，並在背景替每位學生拿成績票（#147）。
    session.begin(startLevel);
    unsaved = true;
    screens.hide();
    await window.showStageStart(startLevel);

    const inputs = sides.map(({ bindings }, index) => createInput(bindings, canvases[index].canvas));
    const tracks = sides.map((side, index) => new Track({
      manifest,
      images,
      input: inputs[index],
      viewport: canvases[index].viewport,
      // 每位玩家的種子不同，題目也不同：兩位並排坐，看旁邊的答案沒有用。
      rng: createRng(seed + index),
      stats: stats[index],
      sessionSeconds,
      startLevelIdx: startLevel - 1,
      updateHud: createHud(side.container, side),
    }));

    function draw() {
      canvases.forEach(({ ctx, canvas }, index) => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        tracks[index].render(ctx);
      });
    }
    for (const canvas of canvases) canvas.onResize = draw;

    function resume() {
      screens.hide();
      // 提示畫面期間按下的轉動鍵丟掉，不在繼續後補轉。
      for (const input of inputs) input.clear();
      playing = true;
    }

    async function finish() {
      ended = true;
      unsaved = false;
      if (mode === 'double') {
        screens.showSaving();
        await session.exit();
        return;
      }
      window.WebGameAudio.playComplete();
      screens.showResult(stats[0].summary(), { onLobby: session.exit });
      screens.finishResult(await session.saveAll(completedLevel));
    }

    async function onLevelEnd() {
      const midway = completedLevel === MID_STAGE;
      // 一進中場就先送第 3 關，之後直接關掉頁面也保得住前三關；送失敗的留在這台電腦之後補送。
      // 中場期間第 3 關已經送出，直接關分頁不必問。
      if (midway) {
        unsaved = false;
        void session.saveAll(MID_STAGE);
      }
      await session.intermission(completedLevel);
      if (midway) unsaved = true;
      resume();
    }

    // 過關畫面與中場休息時，下一題還沒開始，不算看過。
    window.addEventListener('webgame:leave-prompt', () => {
      if (playing) tracks.forEach((track) => track.markSeenUntimed());
    });

    startedAt = window.WebGameRuntime.now();
    resume();
    startLoop({
      update(dt) {
        if (!playing) return false;
        // 換關只看時間與題目長度，和作答無關，所以每位玩家一定在同一步換關：看第一位就好。
        const [lead] = tracks;
        const level = lead.currentLevelNo;
        for (const track of tracks) track.update(dt);
        const timeUp = lead.elapsed >= sessionSeconds;
        if (!timeUp && lead.currentLevelNo === level) return true;

        playing = false;
        completedLevel = level;
        levelEndedAt.set(level, window.WebGameRuntime.now());
        (timeUp ? finish() : onLevelEnd()).catch(fail);
        return true;
      },
      // 提示畫面、中場與結果時賽道停著，畫面沒有變，不必每一格重畫。
      render(advanced) {
        if (advanced) draw();
      },
    });
  } catch (error) {
    fail(error);
  }
}
