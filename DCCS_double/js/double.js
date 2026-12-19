import { mountDCCS, buildTutorialContent } from './dccs.js?v=15';
import { AssetLoadError, loadManifest } from './core/assets.js?v=2';
import { ensureOverlayStyles, renderTutorialInto } from './ui/overlays.js';
import { submitResult, failureMessage, flushPendingResults } from './net/client.js?v=8';
import { readLobbySession, resolveCurrentDay, returnToLobby } from './lobby.js?v=2';
import { readSessionSecondsOverride, markDebugSession } from './debugParams.js?v=2';

const form =
  document.getElementById('setup-form');

const doubleGame =
  document.getElementById('double-game');

const finalResult =
  document.getElementById('final-result');

const sharedOverlay =
  document.getElementById('shared-overlay');

const sharedLoading =
  document.getElementById('shared-loading');

const sharedTitle =
  document.getElementById('shared-title');

const sharedTutorial =
  document.getElementById('shared-tutorial');

const sharedTutorialBody =
  document.getElementById('shared-tutorial-body');

const sharedLevel =
  document.getElementById('shared-level');

const sharedBreak =
  document.getElementById('shared-break');

const sharedBreakContinue =
  document.getElementById('shared-break-continue');

const sharedBreakLobby =
  document.getElementById('shared-break-lobby');

const sharedError =
  document.getElementById('shared-error');

const sharedPlayerInfo =
  document.getElementById('shared-player-info');

const sharedLevelBadge =
  document.getElementById('shared-level-badge');

const sharedLevelMessage =
  document.getElementById('shared-level-message');

const sharedContinue =
  document.getElementById('shared-continue');

const sharedErrorMessage =
  document.getElementById('shared-error-message');

const sharedErrorRetry =
  document.getElementById('shared-error-retry');

// 重新整理整頁：兩位玩家都從頭載入素材，也重新驗證登入。
sharedErrorRetry.addEventListener('click', () => window.location.reload());

function showSharedScreen(target) {
  const screens = [
    sharedLoading,
    sharedTutorial,
    sharedTitle,
    sharedLevel,
    sharedBreak,
    sharedError,
  ];

  for (const screen of screens) {
    if (!screen) continue;
    screen.hidden =
      screen !== target;
  }

  const levelStyle =
    target === sharedLevel || target === sharedBreak;

  sharedOverlay.classList.toggle(
    'level-mode',
    levelStyle
  );

  sharedOverlay.classList.toggle(
    'dccs-overlay-level',
    levelStyle
  );

  sharedOverlay.classList.toggle(
    'tutorial-mode',
    target === sharedTutorial
  );

  sharedOverlay.classList.toggle(
    'dccs-overlay-tutorial',
    target === sharedTutorial
  );

  sharedOverlay.hidden = false;
}

function hideSharedOverlay() {
  sharedOverlay.hidden = true;

  sharedOverlay.classList.remove(
    'level-mode',
    'dccs-overlay-level',
    'tutorial-mode',
    'dccs-overlay-tutorial'
  );
}

function makeDoublePayload(result, pairId) {
  const payload =
    JSON.parse(
      JSON.stringify(result.payload)
    );

  payload.data.mode = 'double';
  payload.data.pairId = pairId;

  return payload;
}

async function submitPlayerResult(payload, player) {
  const submitted =
    await submitResult(payload, { player });
  const { ok, detail } = submitted;

  if (!ok) {
    // submitResult 已負責暫存。拋出錯誤，讓結算畫面顯示送出失敗；訊息是給學生看的說法，原始錯誤寫到 console。
    throw new Error(failureMessage(submitted));
  }

  if (!detail) {
    return {};
  }

  try {
    return JSON.parse(detail);
  } catch (_err) {
    return {};
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function submissionMessage(
  result,
  playerName
) {
  if (result.status === 'fulfilled') {
    return `
      <p class="save-success">
        ${playerName}：成績已成功送出。
      </p>
    `;
  }

  const reason =
    result.reason instanceof Error
      ? result.reason.message
      : String(result.reason);

  // 伺服器可能回傳完整的 HTML 錯誤頁。結算卡只顯示第一行摘要，
  // 避免插入外部 HTML、影響卡片版面，或將不可信內容解析為標記。
  const reasonSummary =
    escapeHtml(
      (reason.split(/\r?\n/, 1)[0] || '未知錯誤')
        .slice(0, 180)
    );

  return `
    <p class="save-error">
      ${playerName}：${reasonSummary}
    </p>
  `;
}

let cameFromLobby = false;

// 只顯示一份共用教學。兩個 mountDCCS 實例皆停用各自的教學層。
async function showSharedTutorial() {
  ensureOverlayStyles();

  try {
    const manifestUrl =
      new URL('../manifest.json', import.meta.url).href;

    const assetBase =
      new URL('../', import.meta.url).href;

    const manifest =
      await loadManifest(manifestUrl);

    renderTutorialInto(
      sharedTutorialBody,
      buildTutorialContent(manifest, assetBase)
    );
  } catch (error) {
    console.warn('操作說明載入失敗，略過：', error);
    return;
  }

  showSharedScreen(sharedTutorial);

  await new Promise((resolve) => {
    let settled = false;

    function finish() {
      if (settled) return;
      settled = true;

      window.removeEventListener('keydown', onKeyDown);
      resolve();
    }

    function onKeyDown(event) {
      if (
        event.code !== 'Enter' &&
        event.code !== 'NumpadEnter' &&
        event.code !== 'Space'
      ) {
        return;
      }

      event.preventDefault();
      finish();
    }

    window.addEventListener('keydown', onKeyDown);
  });

  showSharedScreen(sharedLoading);
}

// startLevel 是起始關，可以是數字或 promise（查報表的結果，不會 reject）；兩位玩家的引擎各自在第一個關卡提示前等它。
async function startSession(player1, player2, startLevel = 1) {
    const startLevelReady = Promise.resolve(startLevel);

    const sessionSecondsOverride =
      readSessionSecondsOverride();

    if (sessionSecondsOverride !== null) {
      markDebugSession(sessionSecondsOverride);
    }

    const sessionSecondsOption =
      sessionSecondsOverride !== null
        ? { sessionSeconds: sessionSecondsOverride }
        : {};

    // UUID 由 shared/api.js 產生（遊戲頁都會先載入它）。
    const pairId =
      window.WebGameApi.uuid();

    form.hidden = true;
    const setupShell = document.getElementById('setup-shell');
    if (setupShell) setupShell.classList.add('is-hidden');
    finalResult.hidden = true;
    doubleGame.hidden = false;

    showSharedScreen(sharedLoading);

    // 進入遊戲前，由 Tutorial/DCCS_tutorial.html 顯示操作說明。

    if (sharedPlayerInfo) {
      sharedPlayerInfo.textContent =
        `玩家 1：${player1.caseId}　｜　` +
        `玩家 2：${player2.caseId}`;
    }

    // 標題畫面在雙人版不會出現，所以兩側面板各自標出是哪位學生。
    for (const [playerNumber, player] of [[1, player1], [2, player2]]) {
      const label =
        document.getElementById(`player${playerNumber}-case`);

      if (label) {
        label.textContent =
          `玩家 ${playerNumber}：${player.caseId}`;
        label.hidden = false;
      }
    }

    const playerPhases = {
      1: 'loading',
      2: 'loading',
    };

    // 玩家已在教學頁選擇開始。兩側載入後，直接顯示第 1 關提示。
    let bothPlayersReady = true;
    let continueLocked = false;
    let lobbyChosen = false;

    let spaceDown = false;
    let canContinueWithSpace = false;

    function getInternalContinueButtons() {
      return Array.from(
        doubleGame.querySelectorAll(
          '.game-root .dccs-overlay-level:not(.dccs-overlay-break) .dccs-level-continue'
        )
      );
    }

    function getCurrentLevelNumber() {
      const badges =
        Array.from(
          doubleGame.querySelectorAll(
            '.dccs-level-badge'
          )
        );

      for (const badge of badges) {
        const match =
          badge.textContent.match(/\d+/);

        if (match) {
          return Number(match[0]);
        }
      }

      return 1;
    }

    function showCurrentLevel() {
      const levelNumber =
        getCurrentLevelNumber();

      sharedLevelBadge.textContent =
        `第 ${levelNumber} 關`;

      sharedLevelMessage.textContent =
        `準備開始第 ${levelNumber} 關！`;

      // 進入提示時，若空白鍵仍按住，須先放開再按，避免跳過提示。
      canContinueWithSpace =
        !spaceDown;

      showSharedScreen(
        sharedLevel
      );

      // 不將焦點設在按鈕上，避免空白鍵放開時觸發 click 而跳過提示。
      if (
        document.activeElement &&
        typeof document.activeElement.blur ===
          'function'
      ) {
        document.activeElement.blur();
      }
    }

    function showSharedBreak() {
      canContinueWithSpace = !spaceDown;

      showSharedScreen(sharedBreak);

      if (
        document.activeElement &&
        typeof document.activeElement.blur ===
          'function'
      ) {
        document.activeElement.blur();
      }
    }

    function chooseBreak(choice) {
      if (lobbyChosen) {
        return;
      }

      const buttons = doubleGame.querySelectorAll(
        `.game-root [data-break="${choice}"]`
      );

      if (buttons.length < 2) {
        return;
      }

      canContinueWithSpace = false;

      // 返回大廳前等待兩筆成績送出。等待期間顯示送出中的畫面。
      if (choice === 'lobby') {
        lobbyChosen = true;
        sharedLoading.querySelector('h1').textContent =
          '正在送出成績…';
        sharedLoading.querySelector('p').textContent =
          '完成後會自動返回遊戲大廳';
        showSharedScreen(sharedLoading);
      }

      for (const button of buttons) {
        button.click();
      }
    }

    function continueBothPlayers() {
      if (continueLocked) {
        return;
      }

      const buttons =
        getInternalContinueButtons();

      if (buttons.length < 2) {
        return;
      }

      continueLocked = true;
      canContinueWithSpace = false;

      for (const button of buttons) {
        button.click();
      }

      window.setTimeout(
        () => {
          continueLocked = false;
        },
        0
      );
    }

    function handlePlayerPhase(
      playerNumber,
      phase
    ) {
      playerPhases[playerNumber] =
        phase;

      if (
        playerPhases[1] === 'title' &&
        playerPhases[2] === 'title'
      ) {
        bothPlayersReady = true;
        canContinueWithSpace = false;

        showSharedScreen(
          sharedTitle
        );

        return;
      }

      if (
        playerPhases[1] === 'continue-or-lobby' &&
        playerPhases[2] === 'continue-or-lobby'
      ) {
        // 到中場就先送兩位玩家的第 3 關，之後直接關掉頁面也保得住前三關。
        saveMidwayCheckpoint();
        window.setTimeout(showSharedBreak, 0);
        return;
      }

      if (
        playerPhases[1] === 'level-prompt' &&
        playerPhases[2] === 'level-prompt'
      ) {
        window.setTimeout(
          showCurrentLevel,
          0
        );

        return;
      }

      if (
        playerPhases[1] === 'playing' &&
        playerPhases[2] === 'playing'
      ) {
        hideSharedOverlay();
        return;
      }

      // 已顯示「重新載入」時（圖片載入失敗）不覆蓋訊息：兩位玩家載入同一批圖，常會先後都失敗。
      if (phase === 'error' && sharedErrorRetry.hidden) {
        sharedErrorMessage.textContent =
          '其中一位玩家載入失敗，請重新整理後再試一次。';

        showSharedScreen(
          sharedError
        );
      }
    }

    function blockEarlySpace(event) {
      if (
        event.code !== 'Space' ||
        bothPlayersReady
      ) {
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();
    }

    window.addEventListener(
      'keydown',
      blockEarlySpace,
      true
    );

    function handleSharedSpaceDown(event) {
      if (event.code !== 'Space') {
        return;
      }

      if (event.repeat) {
        event.preventDefault();
        return;
      }

      spaceDown = true;

      if (!bothPlayersReady) {
        return;
      }

      event.preventDefault();

      // 標題畫面由兩個遊戲實例自行接收同一個空白鍵。
      if (!sharedTitle.hidden) {
        return;
      }

      if (
        !sharedLevel.hidden &&
        canContinueWithSpace
      ) {
        continueBothPlayers();
        return;
      }

      if (
        !sharedBreak.hidden &&
        canContinueWithSpace
      ) {
        chooseBreak('continue');
      }
    }

    window.addEventListener(
      'keydown',
      handleSharedSpaceDown
    );

    function handleSharedSpaceUp(event) {
      if (event.code !== 'Space') {
        return;
      }

      spaceDown = false;

      if (!sharedLevel.hidden || !sharedBreak.hidden) {
        canContinueWithSpace = true;
      }
    }

    window.addEventListener(
      'keyup',
      handleSharedSpaceUp
    );

    function handleSharedContinue(event) {
      event.preventDefault();

      continueBothPlayers();
    }

    sharedContinue.addEventListener(
      'click',
      handleSharedContinue
    );

    function handleBreakContinue(event) {
      event.preventDefault();
      chooseBreak('continue');
    }

    function handleBreakLobby(event) {
      event.preventDefault();
      chooseBreak('lobby');
    }

    sharedBreakContinue.addEventListener(
      'click',
      handleBreakContinue
    );

    sharedBreakLobby.addEventListener(
      'click',
      handleBreakLobby
    );

    function removeSharedEvents() {
      window.removeEventListener(
        'keydown',
        blockEarlySpace,
        true
      );

      window.removeEventListener(
        'keydown',
        handleSharedSpaceDown
      );

      window.removeEventListener(
        'keyup',
        handleSharedSpaceUp
      );

      sharedContinue.removeEventListener(
        'click',
        handleSharedContinue
      );

      sharedBreakContinue.removeEventListener(
        'click',
        handleBreakContinue
      );

      sharedBreakLobby.removeEventListener(
        'click',
        handleBreakLobby
      );
    }

    const sharedSeed =
      Date.now();

    const player1Handle =
      mountDCCS({
        container:
          document.getElementById(
            'player1-game'
          ),

        student: player1,
        seed: sharedSeed,

        onPhase(phase) {
          handlePlayerPhase(
            1,
            phase
          );
        },

        backgroundKey: null,
        transparentBackground: true,
        viewportAspect: null,

        bindings: {
          rotateShape: ['KeyA'],
          rotateObject: ['KeyD'],
        },

        submit: false,
        showResultScreen: false,
        showTutorial: false,
        autoStart: true,
        startLevel,
        ...sessionSecondsOption,
      });

    // 離開與正常結束共用：每個關卡檢查點（stage）兩位玩家各只送一次。
    // 離開要先確認；取消時什麼都不送，遊戲照常進行。
    const stageSubmissions = new Map();
    let leaving = false;
    let finalSubmitting = false;

    function submitStageOnce(stage, payloads) {
      if (!stageSubmissions.has(stage)) {
        stageSubmissions.set(
          stage,
          Promise.allSettled(
            payloads.map((payload, index) =>
              payload ? submitPlayerResult(payload, index + 1) : null
            )
          )
        );
      }

      return stageSubmissions.get(stage);
    }

    // 中場的第 3 關與離開、中場返回共用同一個檢查點，送過就不再送。
    function saveMidwayCheckpoint() {
      const payloads = [player1Handle, player2Handle]
        .map((handle) => handle.buildLeavePayload(3))
        .map((payload) => payload && makeDoublePayload({ payload }, pairId));
      void submitStageOnce(3, payloads);
    }

    const leaveButton =
      document.getElementById('leave-btn');

    leaveButton.addEventListener('click', async () => {
      // 連點，或最終成績已在送出（送完會自動回大廳），都不再送一次。
      if (leaving || finalSubmitting) return;
      leaving = true;
      leaveButton.disabled = true;
      let confirmed = false;

      try {
        // 先問再存檔：取消時什麼都不送，按鈕恢復可按。
        if (!(await window.confirmLeave())) return;
        // 確認期間場次已結束：交給結束流程送出並導頁。
        if (finalSubmitting) return;
        confirmed = true;
        // 兩位玩家的引擎各有離開保護，確定離開後先拿掉，導頁才不會再跳瀏覽器詢問。
        player1Handle.releaseUnloadGuard();
        player2Handle.releaseUnloadGuard();

        const completed = Math.min(
          player1Handle.completedLevel,
          player2Handle.completedLevel
        );
        // 從第 4 關開始的一局沒有自己的 stage 3（那一列已在後端），只有打完第 6 關才有檢查點。
        const stage = completed >= 6 ? 6 : completed >= 3 && (await startLevelReady) <= 3 ? 3 : 0;
        // 確定離開後遊戲維持暫停到導頁；這段只等送出（逾時用原生計時器），不等遊戲計時器。
        // 組不出成績也照樣導頁：學生已確定離開，不能停在暫停的畫面上。
        if (stage) {
          try {
            const payloads = [player1Handle, player2Handle]
              .map((handle) => handle.buildLeavePayload(stage))
              .map((payload) => payload && makeDoublePayload({ payload }, pairId));
            const results = await submitStageOnce(stage, payloads);
            for (const result of results) {
              if (result.status === 'rejected') console.error(result.reason);
            }
          } catch (error) {
            console.error(error);
          }
        }

        // 送出期間場次已結束：交給結束流程導頁。
        if (finalSubmitting) return;
        window.leaveTo('../Select/index.html');
      } finally {
        // 已確定離開就維持停用，導頁前不能再按。
        if (!confirmed) {
          leaving = false;
          if (!finalSubmitting) leaveButton.disabled = false;
        }
      }
    });

    const player2Handle =
      mountDCCS({
        container:
          document.getElementById(
            'player2-game'
          ),

        student: player2,
        seed: sharedSeed,

        onPhase(phase) {
          handlePlayerPhase(
            2,
            phase
          );
        },

        backgroundKey: null,
        transparentBackground: true,
        viewportAspect: null,

        bindings: {
          rotateShape: ['ArrowLeft'],
          rotateObject: ['ArrowRight'],
        },

        // 玩家 2 的進度條放右側，與玩家 1 左右對稱。
        progressSide: 'right',

        submit: false,
        showResultScreen: false,
        showTutorial: false,
        autoStart: true,
        startLevel,
        ...sessionSecondsOption,
      });

    try {
      const [
        result1,
        result2,
      ] = await Promise.all([
        player1Handle.done,
        player2Handle.done,
      ]);

      removeSharedEvents();

      finalSubmitting = true;
      leaveButton.disabled = true;

      const payload1 =
        makeDoublePayload(
          result1,
          pairId
        );

      const payload2 =
        makeDoublePayload(
          result2,
          pairId
        );

      console.log(
        '玩家 1 雙人成績：',
        payload1
      );

      console.log(
        '玩家 2 雙人成績：',
        payload2
      );

      const finalStage = Math.max(
        result1.summary.stage,
        result2.summary.stage
      );

      // 同一檢查點若已由「離開」送過（例如取消離開後在中場選返回大廳），
      // 不再重送；導頁前等所有送出完成，避免中斷還在送的請求。
      const submissions =
        await submitStageOnce(finalStage, [payload1, payload2]);

      await Promise.all(stageSubmissions.values());

      const player1Accuracy =
        (
          result1.summary.accuracy *
          100
        ).toFixed(1);

      const player2Accuracy =
        (
          result2.summary.accuracy *
          100
        ).toFixed(1);

      // 隱藏結算表。成績送出後，直接返回 Home。需要結算表時，可啟用下方的程式碼。
      /*
      doubleGame.hidden = true;
      hideSharedOverlay();
      finalResult.hidden = false;

      finalResult.innerHTML = `
        <h1 class="result-title">雙人遊戲完成</h1>

        <p class="result-pair-id">
          本局 pairId：
          ${pairId}
        </p>

        <div class="result-players">
          <section class="result-player-card">
            <h2>玩家 1</h2>

            <p>
              個案編號：
              <strong>${escapeHtml(player1.caseId)}</strong>
            </p>

            <p>
              答對：
              <strong>${result1.summary.correct_count}</strong>
            </p>

            <p>
              答錯：
              <strong>${result1.summary.wrong_count}</strong>
            </p>

            <p>
              正確率：
              <strong>${player1Accuracy}%</strong>
            </p>

            ${submissionMessage(
              submissions[0],
              '玩家 1'
            )}
          </section>

          <section class="result-player-card">
            <h2>玩家 2</h2>

            <p>
              個案編號：
              <strong>${escapeHtml(player2.caseId)}</strong>
            </p>

            <p>
              答對：
              <strong>${result2.summary.correct_count}</strong>
            </p>

            <p>
              答錯：
              <strong>${result2.summary.wrong_count}</strong>
            </p>

            <p>
              正確率：
              <strong>${player2Accuracy}%</strong>
            </p>

            ${submissionMessage(
              submissions[1],
              '玩家 2'
            )}
          </section>
        </div>

        <div class="result-actions">
          <button
            type="button"
            id="play-again"
          >
            再玩一次
          </button>

          ${
            cameFromLobby
              ? '<button type="button" id="back-to-lobby">回遊戲大廳</button>'
              : ''
          }
        </div>
      `;

      document
        .getElementById('play-again')
        .addEventListener(
          'click',

          () => {
            window.location.reload();
          }
        );

      // 雙人模式手動返回，供兩位受試者查看成績與送出狀態。
      if (cameFromLobby) {
        document
          .getElementById('back-to-lobby')
          .addEventListener(
            'click',
            returnToLobby
          );
      }
      */
      // 場次已結束、成績已送，直接導頁。
      window.location.href = '../Select/index.html';
    } catch (error) {
      removeSharedEvents();

      console.error(error);

      // 圖片載入失敗多半是網路問題：留在共用的錯誤畫面，給「重新載入」按鈕，
      // 不換成沒有按鈕的「遊戲發生錯誤」文字。
      if (error instanceof AssetLoadError) {
        sharedErrorMessage.textContent = error.message;
        sharedErrorRetry.hidden = false;
        showSharedScreen(sharedError);
        sharedErrorRetry.focus();
        return;
      }

      doubleGame.hidden = true;
      hideSharedOverlay();
      finalResult.hidden = false;

      finalResult.textContent =
        `遊戲發生錯誤：${error.message}`;
    }
}

// 雙人資料只來自 Home 登入。
async function bootFromLobby() {
  const session = readLobbySession();
  if (!session || session.mode !== 'double') return false;

  const [lobby1, lobby2] = session.players;

  let day1 = lobby1.currentDay;
  let day2 = lobby2.currentDay;
  if (!day1 || !day2) {
    try {
      const [resolved1, resolved2] = await Promise.all([
        day1 ? Promise.resolve(day1) : resolveCurrentDay(lobby1),
        day2 ? Promise.resolve(day2) : resolveCurrentDay(lobby2),
      ]);
      day1 = day1 || resolved1;
      day2 = day2 || resolved2;
    } catch (err) {
      console.warn('無法自動判斷 currentDay，改由人工填寫：', err);
      return false;
    }
  }

  cameFromLobby = true;

  // 兩位學生這個課次都已完成前半才從第 4 關開始；不會 reject。
  // 先等這台電腦的待送成績補送完（最多 3 秒，和 mountDCCS 的補送是同一次），再查報表（最多 5 秒）。
  // 不在這裡等：startSession 先顯示載入畫面、綁好離開，查詢和載入關卡資料、圖片同時進行。
  const startLevel = window.WebGameSecondHalf
    ? window.WebGameSecondHalf.startStage('DCCS', { mode: 'double', slots: [1, 2], flush: () => flushPendingResults() })
    : 1;

  await startSession(
    { grade: lobby1.grade, caseId: lobby1.caseId, school: lobby1.school, currentDay: day1 },
    { grade: lobby2.grade, caseId: lobby2.caseId, school: lobby2.school, currentDay: day2 },
    startLevel
  );

  return true;
}

bootFromLobby().then((started) => {
  if (started) return;
  window.location.href = '../Home/index.html';
});
