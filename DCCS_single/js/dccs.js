// 可嵌入的 DCCS 公開 API。每次 mountDCCS() 都維護獨立狀態。

import { CONFIG } from './config.js';
import { createLoop } from './core/loop.js';
import { createInput } from './core/input.js?v=2';
import { AssetLoadError, loadManifest, preloadImages } from './core/assets.js?v=2';
import { Track } from './game/track.js?v=2';
import { createStats } from './game/stats.js?v=2';
import { buildPayload, submitResult, flushPendingResults, failureMessage } from './net/client.js?v=9';
import { resolveSubmitUrl } from './net/apiBase.js';
import { createOverlays } from './ui/overlays.js?v=4';

// 雙人頁面只允許一個實例重送暫存成績。
let pendingFlushStarted = false;

/**
 * 單頁操作說明。依 SPEC 1.4，不顯示答題規則。
 *
 * @param {object} manifest
 * @param {string} assetBase manifest 相對路徑的基準網址
 * @returns {object} 傳給 overlays.showTutorial 的內容
 */
export function buildTutorialContent(manifest, assetBase) {
  const toSrc = (item) =>
    new URL(item.src, assetBase).href;

  const shapes =
    Array.isArray(manifest.shapes)
      ? manifest.shapes.slice(0, 3).map((item) => ({
          src: toSrc(item),
          framed: true,
        }))
      : [];

  const firstCategory =
    Array.isArray(manifest.categories) && manifest.categories.length > 0
      ? manifest.categories[0]
      : null;

  const objects =
    firstCategory && Array.isArray(firstCategory.images)
      ? firstCategory.images.slice(0, 3).map((item) => ({
          src: toSrc(item),
        }))
      : [];

  return {
    title: '先學會怎麼操作',
    lead: '遊戲裡有上、下兩排選項，請用不同的按鍵轉動它們。',
    rows: [
      {
        label: '控制上排',
        keys: ['←', 'A'],
        note: '每按一下，上排會轉動一格。',
        images: shapes,
      },
      {
        label: '控制下排',
        keys: ['→', 'D'],
        note: '每按一下，下排會轉動一格。',
        images: objects,
      },
    ],
    answer: '物件通過兩排選項時，停在正中間的圖案，就是你的答案。',
    reassurance: '別緊張，答錯不扣分，遊戲也不會重來。',
  };
}

export const DCCS_DEFAULT_BINDINGS = {
  rotateShape: ['ArrowLeft', 'KeyA'],
  rotateObject: ['ArrowRight', 'KeyD'],
};

function createRng(seed) {
  let t = seed >>> 0;

  return function rng() {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function timeInfo(ms) {
  return {
    iso: new Date(ms).toISOString(),
    ms,
  };
}

function emptySummary() {
  return {
    frameCorrectCount: 0,
    frameWrongCount: 0,
    categoryCorrectCount: 0,
    categoryWrongCount: 0,
    modelCorrectCount: 0,
    modelWrongCount: 0,
    correct_count: 0,
    wrong_count: 0,
    accuracy: 0,
    duration: 0,
    stage: 0,
    levelsPlayed: '',
  };
}

export function mountDCCS(options) {
  const opts = options || {};

  const container = opts.container;

  if (!container) {
    throw new Error('mountDCCS: options.container is required');
  }

  const student = opts.student;

  if (
    !student ||
    !student.grade ||
    !student.caseId ||
    !student.school ||
    student.currentDay === undefined ||
    student.currentDay === null ||
    student.currentDay === ''
  ) {
    throw new Error(
      'mountDCCS: options.student requires grade, caseId, school, currentDay'
    );
  }

  const seed =
    opts.seed !== undefined && opts.seed !== null
      ? opts.seed
      : Date.now();

  const lessonId = opts.lessonId || 'lesson_DCCS';

  const sessionSeconds =
    opts.sessionSeconds ?? CONFIG.SESSION_SECONDS;

  if (!Number.isFinite(sessionSeconds) || sessionSeconds <= 0) {
    throw new Error(
      'mountDCCS: options.sessionSeconds must be a positive finite number'
    );
  }

  const bindings =
    opts.bindings || DCCS_DEFAULT_BINDINGS;

  const manifestUrl =
    opts.manifestUrl ||
    new URL('../manifest.json', import.meta.url).href;

  const assetBase =
    opts.assetBase ||
    new URL('../', import.meta.url).href;

  const backgroundKey =
    opts.backgroundKey === undefined
      ? 'single'
      : opts.backgroundKey;

  const transparentBackground =
    !!opts.transparentBackground;

  const viewportAspect =
    opts.viewportAspect === undefined
      ? 16 / 9
      : opts.viewportAspect;

  // 直立進度條放哪一側；雙人模式的玩家 2 傳 'right'。
  const progressSide =
    opts.progressSide === 'right' ? 'right' : 'left';

  // 起始關。同一個課次已完成前半時傳 4：只玩第 4～6 關，統計與 duration 只算後半，
  // 不出現中場，第 4、5 關離開不送（stage 3 那一列已經在後端）。
  // 也可以傳 promise（WebGameSecondHalf.startStage 的結果）：載入畫面照常顯示，
  // 到第一個關卡提示前才等它。reject 或不是 2 以上的整數都從第 1 關開始。
  const startLevelReady =
    Promise.resolve(opts.startLevel).then(
      (value) => (Number.isInteger(value) && value > 1 ? value : 1),
      () => 1
    );
  let startLevel = 1;

  const autoStart = !!opts.autoStart;

  const showTutorial =
    opts.showTutorial !== false;

  const showResultScreen =
    opts.showResultScreen !== false;

  const submit =
    opts.submit !== false;

  const submitUrl =
    opts.submitUrl || resolveSubmitUrl();

  if (!pendingFlushStarted) {
    pendingFlushStarted = true;
    // 在背景重送成績，不阻止本場遊戲開始。失敗時保留資料，供下次重送。
    flushPendingResults({ url: submitUrl }).catch(() => {});
  }

  const onPhase =
    typeof opts.onPhase === 'function'
      ? opts.onPhase
      : null;

  // 逐題資料只儲存在記憶體中。遊戲中離開頁面會遺失資料，須顯示瀏覽器的離開確認。
  const PHASES_IN_PROGRESS = new Set([
    'level-prompt',
    'playing',
    'submitting',
  ]);

  function guardUnload(shouldGuard) {
    // 已確認離開：之後的階段（例如送出檢查點）不再掛回保護。
    if (shouldGuard && unloadReleased) {
      return;
    }

    if (shouldGuard === !!unloadHandler) {
      return;
    }

    if (shouldGuard) {
      unloadHandler = (event) => {
        // 登入逾時、別的分頁登出或換人時 sessionStorage 已先清空才導回 Home，這時不問，免得擋住登出。
        if (!sessionStorage.getItem('user_role')) return;
        event.preventDefault();
        // 舊版瀏覽器需要有值的 returnValue 才會顯示提示。
        event.returnValue = '';
      };

      window.addEventListener('beforeunload', unloadHandler);
      return;
    }

    window.removeEventListener('beforeunload', unloadHandler);
    unloadHandler = null;
  }

  /** 使用者已在頁面內確認離開：拿掉離開保護，導頁時不再跳瀏覽器的離開詢問。 */
  function releaseUnloadGuard() {
    unloadReleased = true;
    guardUnload(false);
  }

  /**
   * 先在頁面內問要不要離開（shared/leave-confirm.js）。
   * 取消回傳 false，什麼都不做；確定則拿掉離開保護後回傳 true。
   */
  async function confirmLeave() {
    if (!(await window.confirmLeave())) {
      return false;
    }

    releaseUnloadGuard();
    return true;
  }

  function emitPhase(phase) {
    // 在 onPhase 前執行，讓未傳入 onPhase 的呼叫端也有離開保護。
    guardUnload(PHASES_IN_PROGRESS.has(phase));

    if (!onPhase) {
      return;
    }

    try {
      onPhase(phase);
    } catch (_error) {
      // 外部事件錯誤不影響遊戲。
    }
  }

  container.innerHTML = '';

  const previousPosition =
    getComputedStyle(container).position;

  if (previousPosition === 'static') {
    container.style.position = 'relative';
  }

  container.style.overflow = 'hidden';

  const canvas =
    document.createElement('canvas');

  canvas.className = 'dccs-canvas';

  Object.assign(canvas.style, {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    display: 'block',
    background: transparentBackground
      ? 'transparent'
      : '#000',
  });

  const ctx =
    canvas.getContext('2d');

  if (!ctx) {
    throw new Error(
      'mountDCCS: 2D canvas context is unavailable'
    );
  }

  container.appendChild(canvas);

  let viewport = {
    x: 0,
    y: 0,
    w: 0,
    h: 0,
  };

  let track = null;

  function resizeCanvas() {
    const rect =
      container.getBoundingClientRect();

    const dpr =
      window.devicePixelRatio || 1;

    const cssWidth =
      Math.max(1, rect.width);

    const cssHeight =
      Math.max(1, rect.height);

    canvas.width =
      Math.round(cssWidth * dpr);

    canvas.height =
      Math.round(cssHeight * dpr);

    let viewportWidth = canvas.width;
    let viewportHeight = canvas.height;
    let viewportX = 0;
    let viewportY = 0;

    if (
      Number.isFinite(viewportAspect) &&
      viewportAspect > 0
    ) {
      viewportHeight =
        canvas.width / viewportAspect;

      if (viewportHeight > canvas.height) {
        viewportHeight = canvas.height;
        viewportWidth =
          canvas.height * viewportAspect;
      }

      viewportX =
        (canvas.width - viewportWidth) / 2;

      viewportY =
        (canvas.height - viewportHeight) / 2;
    }

    viewport = {
      x: viewportX,
      y: viewportY,
      w: viewportWidth,
      h: viewportHeight,
    };

    if (track) {
      track.setViewport(viewport);
    }
  }

  resizeCanvas();

  const resizeObserver =
    new ResizeObserver(() => resizeCanvas());

  resizeObserver.observe(container);

  const overlays =
    createOverlays(container);

  let input = null;
  let loop = null;
  let statsInstance = null;
  const progressApi = { completedLevel: 0 };
  let manifestRef = null;
  let sessionId = '';
  // 送出的 startTime（真實時間）。
  let startedAtMs = null;
  let destroyed = false;
  let unloadHandler = null;
  let unloadReleased = false;
  let settleDone;
  let rejectDone;

  const done =
    new Promise((resolve, reject) => {
      settleDone = resolve;
      rejectDone = reject;
    });

  function fail(errorValue) {
    const error =
      errorValue instanceof Error
        ? errorValue
        : new Error(String(errorValue));

    if (!destroyed) {
      // 素材載入失敗多半是網路問題，給學生重新載入的按鈕；詳細檔名只記在主控台。
      const canRetry = error instanceof AssetLoadError;
      if (canRetry) console.error(error.detail);
      overlays.showError(error.message, { retry: canRetry });
      emitPhase('error');
      rejectDone(error);
    }
  }

  function cleanupRuntime() {
    if (loop) {
      loop.stop();
      loop = null;
    }

    if (input) {
      input.destroy();
      input = null;
    }

    resizeObserver.disconnect();
    guardUnload(false);
  }

  // 這一局的 submissionId：中場先送的第 3 關與打完的第 6 關共用，後端用較高關卡更新同一列。
  // 一次 mountDCCS 就是一局；開局就產生，同時用這位學生的登入在背景拿這一局的成績開局票
  // （#147，shared/api.js 的 newSubmissionId）。存檔時才拿，網路正不穩，拿不到就送不進去。
  // 雙人局由 double.js 替兩位一起產生一個、兩個實例共用（opts.submissionId），
  // 後端用它和兩位學生推導 pair_id（#196）。
  const playSubmissionId = opts.submissionId || window.WebGameApi.newSubmissionId(student);

  function buildResultPayload(
    summary,
    endedAtMs
  ) {
    const payload = buildPayload({
      lessonId,

      student: {
        grade: student.grade,
        caseId: student.caseId,
        school: student.school,
        currentDay: student.currentDay,

        startTime: timeInfo(
          startedAtMs || Date.now()
        ),

        endTime: timeInfo(
          endedAtMs || Date.now()
        ),
      },

      summary,
    });
    payload.data.submissionId = playSubmissionId;
    return payload;
  }

  // 遊戲時鐘（shared/game-runtime.js 的 WebGameRuntime.now()）：暫停時（離開確認框、
  // 從上一頁返回）停住。duration 用它計算，startTime／endTime 再用 toWallTime 換回真實時間。
  // 沒有載入 game-runtime.js 時退回 Date.now()。
  function clockNow() {
    const runtime = window.WebGameRuntime;
    return runtime ? runtime.now() : Date.now();
  }

  function wallTimeOf(clock) {
    const runtime = window.WebGameRuntime;
    return Math.round(runtime ? runtime.toWallTime(clock) : clock);
  }

  // 第 1 關提示按下繼續、開始計時當下的遊戲時鐘。
  let startedAtClock = null;
  // 每關結束當下的遊戲時鐘（關卡序號 → 時鐘）。
  const levelEndClocks = new Map();

  /**
   * 算到第 stage 關結束為止的 duration 與 endTime。duration 是遊戲時鐘的差：
   * 包含關卡提示、過關畫面與中場休息，只扣暫停（SPEC 4.11）。
   * 還沒有那一關的結束時間（例如場次中止）就算到現在。
   */
  function timingAt(stage) {
    const endClock =
      levelEndClocks.has(stage)
        ? levelEndClocks.get(stage)
        : clockNow();

    return {
      durationMs:
        startedAtClock === null
          ? 0
          : Math.max(0, Math.round(endClock - startedAtClock)),
      endedAtMs: wallTimeOf(endClock),
    };
  }

  /** 最後完成那一關的序號；一關都還沒完成時為 0。 */
  function lastCompletedLevel() {
    return levelEndClocks.size > 0
      ? Math.max(...levelEndClocks.keys())
      : 0;
  }

  // 第 stage 關為止的檢查點成績（中場先送、雙人版離開時用）。endTime／duration 算到該關結束當下。
  function buildCheckpointPayload(stage) {
    if (!statsInstance) return null;
    const { durationMs, endedAtMs } = timingAt(stage);
    statsInstance.setDuration(durationMs);
    const summary = statsInstance.summary();
    summary.stage = stage;
    return buildResultPayload(summary, endedAtMs);
  }

  function destroy() {
    if (destroyed) {
      return;
    }

    destroyed = true;

    cleanupRuntime();

    const timing =
      timingAt(lastCompletedLevel());

    if (statsInstance) {
      statsInstance.setDuration(
        timing.durationMs
      );
    }

    const summary =
      statsInstance
        ? statsInstance.summary()
        : emptySummary();

    const rows =
      statsInstance
        ? statsInstance.rows()
        : [];

    const warnings =
      manifestRef &&
      Array.isArray(manifestRef.warnings)
        ? manifestRef.warnings
        : [];

    const notes =
      manifestRef &&
      Array.isArray(manifestRef.notes)
        ? manifestRef.notes
        : [];

    let payload = null;

    try {
      payload =
        buildResultPayload(
          summary,
          timing.endedAtMs
        );
    } catch (_error) {
      // 中止時如果資料不完整，就不建立 payload。
    }

    overlays.destroy();
    container.innerHTML = '';

    emitPhase('done');

    settleDone({
      aborted: true,
      sessionId,
      seed,
      summary,
      rows,
      payload,
      warnings,
      notes,
      submitted: null,
    });
  }

  async function run() {
    try {
      emitPhase('loading');

      overlays.showLoading(
        '正在讀取關卡資料…'
      );

      const manifest =
        await loadManifest(manifestUrl);

      if (destroyed) {
        return;
      }

      manifestRef = manifest;

      const images =
        await preloadImages(
          manifest,
          assetBase,
          {
            onProgress: (loaded, total) => {
              overlays.showLoading(`正在載入圖片…（${loaded}／${total}）`);
            },
          }
        );

      if (destroyed) {
        return;
      }

      const rng =
        createRng(seed);

      sessionId =
        `${Date.now().toString(36)}-` +
        `${Math.floor(rng() * 1e9).toString(36)}`;

      const tutorialStartsSession =
        showTutorial && !autoStart;

      if (tutorialStartsSession) {
        emitPhase('tutorial');

        await overlays.showTutorial(
          buildTutorialContent(manifest, assetBase)
        );

        if (destroyed) {
          return;
        }
      }

      let levelPromptActive = false;
      let completedLevel = 0;
      let ended = false;
      // 場次結束後送出成績的請求；送完（成功、失敗都會先存好）才能導頁。
      let finalSubmission = null;
      // 單人版到中場就先送第 3 關，之後直接關掉頁面也保得住前三關；失敗時 submitResult 會存到本機下次重送。
      // 雙人版（submit: false）由 double.js 一起送兩位玩家。
      let midwaySubmission = null;

      function saveMidway() {
        if (!submit || midwaySubmission) return;
        midwaySubmission = submitResult(
          buildCheckpointPayload(3),
          { url: submitUrl }
        );
      }

      let leaveRequested = false;

      // 先確認再存檔：取消時什麼都不送，遊戲照常繼續；確定後才送檢查點並回大廳。
      async function leave() {
        if (destroyed || leaveRequested) return;
        leaveRequested = true;

        if (!(await confirmLeave())) {
          leaveRequested = false;
          return;
        }

        // 從第 4 關開始的一局沒有自己的 stage 3，只有打完第 6 關才有檢查點。
        const stage = completedLevel >= 6 ? 6 : completedLevel >= 3 && startLevel <= 3 ? 3 : 0;
        if (destroyed || !stage || ended) {
          // 場次已結束、成績還在送：等送完再導頁。導頁會中斷請求，失敗也來不及存到本機，
          // 成績就不見了。送出有自己的 15 秒逾時（不受遊戲暫停影響），不會一直等。
          // 這裡不另送一筆，leaveRequested 也維持 true，之後再按離開不會重來。
          if (finalSubmission) await finalSubmission.catch(() => {});
          window.leaveTo('../Select/index.html');
          return;
        }
        ended = true;
        // 成功時 finish() 會完成 handle.done，由 main.js 導回選遊戲頁。
        // 這裡再 leaveTo 會多導一次。失敗時 done 不會完成，才由這裡導頁。
        void finish({ skipResult: true, stage }).catch((error) => {
          fail(error);
          window.leaveTo('../Select/index.html');
        });
      }

      exitApi.leave = leave;

      async function waitForContinueOrLobby() {
        levelPromptActive = true;
        emitPhase('continue-or-lobby');

        const choice = await overlays.showContinueOrLobby();

        if (destroyed) {
          return null;
        }

        if (input) {
          input.takePresses('rotateShape');
          input.takePresses('rotateObject');
        }

        overlays.hideAll();
        levelPromptActive = false;
        if (choice === 'continue') {
          emitPhase('playing');
        }
        return choice;
      }

      async function waitForLevelPrompt(
        levelNumber
      ) {
        levelPromptActive = true;

        emitPhase('level-prompt');

        await overlays.showLevelPrompt(
          levelNumber
        );

        if (destroyed) {
          return false;
        }

        if (input) {
          input.takePresses(
            'rotateShape'
          );

          input.takePresses(
            'rotateObject'
          );
        }

        overlays.hideAll();

        levelPromptActive = false;

        emitPhase('playing');

        return true;
      }

      startLevel = await startLevelReady;

      if (destroyed) {
        return;
      }

      const startLevelIdx =
        Array.isArray(manifest.levels)
          ? Math.min(startLevel - 1, manifest.levels.length - 1)
          : 0;

      const firstLevel =
        Array.isArray(manifest.levels)
          ? manifest.levels[startLevelIdx]
          : null;

      if (firstLevel) {
        const continued =
          await waitForLevelPrompt(
            firstLevel.levelNo || startLevelIdx + 1
          );

        if (!continued) {
          return;
        }
      } else {
        overlays.hideAll();
        emitPhase('playing');
      }

      statsInstance = createStats();

      input =
        createInput(bindings);

      resizeCanvas();

      track = new Track({
        manifest,
        images,
        input,
        viewport,
        rng,
        stats: statsInstance,
        backgroundKey,
        sessionSeconds,
        progressSide,
        startLevelIdx,
      });

      startedAtClock = clockNow();
      startedAtMs = wallTimeOf(startedAtClock);

      let finishStarted = false;

      async function finish(options) {
        if (finishStarted) return;
        finishStarted = true;
        const skipResult = !!(options && options.skipResult);

        if (loop) {
          loop.stop();
        }

        if (input) {
          input.destroy();
        }

        // 指定檢查點（離開）就算到那一關結束；否則算到最後完成那一關結束。
        const timing =
          timingAt(
            options && Number.isFinite(options.stage)
              ? options.stage
              : lastCompletedLevel()
          );

        statsInstance.setDuration(
          timing.durationMs
        );

        const summary =
          statsInstance.summary();

        if (options && Number.isFinite(options.stage)) {
          summary.stage = options.stage;
        }

        const rows =
          statsInstance.rows();

        const warnings =
          Array.isArray(manifest.warnings)
            ? manifest.warnings
            : [];

        const notes =
          Array.isArray(manifest.notes)
            ? manifest.notes
            : [];

        const payload =
          buildResultPayload(
            summary,
            timing.endedAtMs
          );

        let submitted = null;
        const shouldShowResult =
          showResultScreen && !skipResult;
        if (shouldShowResult) window.WebGameAudio?.playComplete();

        if (destroyed) {
          return;
        }

        if (submit) {
          emitPhase('submitting');

          if (shouldShowResult) {
            overlays.showResult(
              summary,
              '正在送出成績…'
            );
          }

          // 只到第 3 關（中場返回、第 4–5 關離開）且中場已送過：沿用那一筆，不再另送。
          finalSubmission =
            midwaySubmission && summary.stage <= 3
              ? midwaySubmission
              : submitResult(
                payload,
                { url: submitUrl }
              );

          submitted = await finalSubmission;

          if (destroyed) {
            return;
          }

          if (shouldShowResult) {
            const message =
              submitted.ok
                ? '成績已送出。'
                : failureMessage(submitted);

            overlays.setResultStatus(
              message
            );
          }
        } else if (shouldShowResult) {
          overlays.showResult(
            summary,
            ''
          );
        }

        if (destroyed) {
          return;
        }

        if (shouldShowResult) {
          await overlays.waitForResultLobby();
          if (destroyed) {
            return;
          }
        }

        emitPhase('done');

        settleDone({
          aborted: false,
          sessionId,
          seed,
          summary,
          rows,
          payload,
          warnings,
          notes,
          submitted,
        });
      }

      loop = createLoop({
        update(deltaTime) {
          if (ended) {
            return;
          }

          if (levelPromptActive) {
            input.takePresses(
              'rotateShape'
            );

            input.takePresses(
              'rotateObject'
            );

            return;
          }

          const previousLevel =
            track.currentLevelNo;

          track.update(deltaTime);

          if (
            track.elapsed >= sessionSeconds
          ) {
            ended = true;
            // 場次時間到，最後這一關結束。
            levelEndClocks.set(track.currentLevelNo, clockNow());

            void finish().catch(fail);

            return;
          }

          const currentLevel =
            track.currentLevelNo;

          if (
            currentLevel !== previousLevel
          ) {
            // 第 previousLevel 關結束當下。
            levelEndClocks.set(previousLevel, clockNow());

            void (async () => {
              completedLevel = Math.max(completedLevel, previousLevel);
              progressApi.completedLevel = completedLevel;

              if (previousLevel === 3 && currentLevel === 4) {
                saveMidway();
                const choice = await waitForContinueOrLobby();
                if (!choice || destroyed) return;
                if (choice === 'lobby') {
                  ended = true;
                  void finish({ skipResult: true }).catch(fail);
                  return;
                }
                emitPhase('playing');
              }

              if (previousLevel !== 3) {
                levelPromptActive = true;
                await window.showStageClear(previousLevel);
                if (destroyed) return;
                if (input) {
                  input.takePresses('rotateShape');
                  input.takePresses('rotateObject');
                }
                levelPromptActive = false;
                emitPhase('playing');
              }
            })();
          }
        },

        render(alpha) {
          if (transparentBackground) {
            ctx.clearRect(
              0,
              0,
              canvas.width,
              canvas.height
            );
          } else {
            ctx.fillStyle = '#000';

            ctx.fillRect(
              0,
              0,
              canvas.width,
              canvas.height
            );
          }

          track.render(ctx, alpha);
        },
      });

      loop.start();
    } catch (error) {
      fail(error);
    }
  }

  // 場次開始前（載入、說明畫面）的離開：沒有成績可送，確認後直接回大廳。
  const exitApi = {
    async leave() {
      if (await confirmLeave()) {
        window.leaveTo('../Select/index.html');
      }
    },
  };

  void run();

  return {
    done,
    destroy,
    leave() {
      return exitApi.leave();
    },
    /** 雙人版自己問過、確定要離開時呼叫：之後導頁不再跳瀏覽器的離開詢問。 */
    releaseUnloadGuard,
    get completedLevel() {
      return progressApi.completedLevel;
    },
    buildLeavePayload(stage) {
      return buildCheckpointPayload(stage);
    },

    get elapsed() {
      return track
        ? track.elapsed
        : 0;
    },
  };
}
