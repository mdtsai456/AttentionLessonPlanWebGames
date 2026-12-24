// 一局賽道攔截的流程：載入、關卡提示、賽道、中場、離開、存檔與結算。
// 單人一位玩家、雙人兩位，走同一條路：一個迴圈推進每位玩家的賽道，提示畫面、時間與進度整局共用一份。
// 起始關、存檔點與離開五款遊戲共用（shared/game-session.js）。

import { CONFIG } from './config.js';
import { AssetLoadError, loadManifest, preloadImages } from './core/assets.js';
import { createInput } from './core/input.js';
import { startLoop } from './core/loop.js';
import { markDebugSession, readSeedOverride, readSessionSecondsOverride } from './debugParams.js';
import { createStats } from './game/stats.js';
import { Track } from './game/track.js';
import { buildResult } from './net/payload.js';
import { createCanvas } from './render/canvas.js';
import { createScreens } from './ui/screens.js';

// 網址一律相對 import.meta.url，不要寫死以 / 開頭的路徑：遊戲可能掛在子目錄下。
const BASE_URL = new URL('../', import.meta.url).href;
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
 *   container: HTMLElement, bindings: object, progressSide?: 'left'|'right'}>}} options
 *   root：提示畫面蓋住的範圍。sides：每位玩家的畫面位置、按鍵與版面（後兩項見 Track）。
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
      return buildResult({
        startTime: toWallTime(startedAt),
        endTime: toWallTime(endedAt),
        duration: endedAt - startedAt,
        summary: stats[index].summary(level),
      });
    },
  });

  // 同一個課次已完成前半（雙人要兩位都是）就從第 4 關開始；不會 reject。
  // 不在這裡等：先顯示載入畫面、綁好離開，查詢和載入關卡資料、圖片同時進行。
  const startLevelReady = session.startStage();

  // 先問再存檔：取消時什麼都不送，遊戲照常繼續。確定後遊戲維持暫停到導頁。
  leaveButton.addEventListener('click', session.leave);

  function fail(error) {
    console.error(error.detail ?? error);
    unsaved = false;
    // 素材載入失敗多半是網路問題，給學生重新載入的按鈕；詳細檔名只記在主控台。
    screens.showError(error.message, { retry: error instanceof AssetLoadError });
  }

  try {
    screens.showLoading('正在讀取關卡資料…');
    const manifest = await loadManifest(new URL('manifest.json', BASE_URL).href);
    const images = await preloadImages(manifest, BASE_URL, {
      onProgress: (loaded, total) => screens.showLoading(`正在載入圖片…（${loaded}／${total}）`),
    });

    const startLevel = await startLevelReady;
    // 圖片載好才算開局：這時產生 submissionId，並在背景替每位學生拿成績票（#147）。
    session.begin(startLevel);
    unsaved = true;
    await screens.promptLevel(startLevel);

    const inputs = sides.map(({ bindings }, index) => createInput(bindings, canvases[index].canvas));
    const tracks = sides.map(({ progressSide }, index) => new Track({
      manifest,
      images,
      input: inputs[index],
      viewport: canvases[index].viewport,
      // 每位玩家各自一份、種子相同的亂數：兩位的題目一樣。
      rng: createRng(seed),
      stats: stats[index],
      sessionSeconds,
      startLevelIdx: startLevel - 1,
      progressSide,
    }));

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

    startedAt = window.WebGameRuntime.now();
    resume();
    startLoop({
      update(dt) {
        if (!playing) return;
        // 換關只看時間與題目長度，和作答無關，所以每位玩家一定在同一步換關：看第一位就好。
        const [lead] = tracks;
        const level = lead.currentLevelNo;
        for (const track of tracks) track.update(dt);
        const timeUp = lead.elapsed >= sessionSeconds;
        if (!timeUp && lead.currentLevelNo === level) return;

        playing = false;
        completedLevel = level;
        levelEndedAt.set(level, window.WebGameRuntime.now());
        (timeUp ? finish() : onLevelEnd()).catch(fail);
      },
      render() {
        canvases.forEach(({ ctx, canvas }, index) => {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          tracks[index].render(ctx);
        });
      },
    });
  } catch (error) {
    fail(error);
  }
}
