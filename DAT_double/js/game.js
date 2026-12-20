export const ROUND_MS = 10000;
export const AIM_SPEED = 45;
export const ANIMAL_SPEED = 4;
export const TOTAL_STAGES = 6;
const STAGE_MS = 60000;
const PRACTICE_STAGES = 1;
const PRACTICE_QUESTIONS = 2;
const STREAK_TO_EVOLVE = 5; // 每次動物升級所需的連續答對題數

// 出題規則在 shared/dat-questions.js，和單人同一份（#188）。
// 練習題的題型前面加「【練習 1/2】」，只是標示。
function practiceQuestions(count) {
  return window.DatQuestions.practiceQuestions(count)
    .map((q, i) => ({ ...q, type: `【練習 ${i + 1}/${count}】${q.type}` }));
}

export function createPlayer(element, bindings, answerCodes, answerLabel, playerIndex, getState) {
  const $ = (id) => element.querySelector(`[data-ui="${id}"]`);

  const backHomeBtn = $('back-home');
  if (backHomeBtn) {
    backHomeBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      getState().exitGame();
    });
  }

  $('pause').addEventListener('click', () => {
    if (getState().playMode === 'game') return;
    paused = !paused;
    lastTime = undefined;
    keys.clear();
    pointerDirections.clear();
    $('pause').textContent = paused ? '繼續' : '暫停';
    enableAnswers(!paused && phase === 'answer' && !submitted);
  });

  const answerButtons = [$('answer-true')];
  const keys = new Set();
  const pointerDirections = new Map();
  window.addEventListener("webgame:pause", () => { keys.clear(); pointerDirections.clear(); });

  let phase = 'loading', paused = false, lastTime, elapsed = 0;
  let submitted = false;
  let isPractice = false;
  let questions = [], index = 0;

  let currentStage = 1;
  let totalStageQuestionsCount = 0;
  let score = 0, wrong = 0, offTarget = 0, timedOut = 0;
  let startTimeMs = 0, endTimeMs = 0;

  let aim = { x: 25, y: 50 }, animal = { x: 55, y: 50, vx: 1, vy: .7 };

  let stageCount = TOTAL_STAGES;
  let stageHits = [];
  let levelAccuracies = [];
  let reactionSamples = [];
  let activeMs = 0;
  let focusMs = 0;
  let clearedMidBreak = false;
  let stageDeadline = 0;
  let midStageStats = null; // 第 3 關結束時的統計，供第 4–5 關離開時的中場檢查點使用

  // 雙人模式的動物升級變數與切換函式
  let animalAssetList = [];
  let currentAssetIndex = 0;
  let animalImageGeneration = 0;
  let consecutiveCorrect = 0;

  // 這位玩家這一局看到的動物圖與改用內建的原因，隨成績送出（shared/assets-used.js，#154）。
  const assetsTracker = window.WebGameAssetsUsed.createTracker();

  async function setAnimalAssets(list) {
    animalAssetList = list;
    currentAssetIndex = 0;
    const imgElem = element.querySelector('#animal-image, [data-ui="animal-image"], .animal-image');
    if (imgElem) window.DatAssets.trackImage(imgElem, assetsTracker);
    if (imgElem && animalAssetList.length > 0) {
      animalImageGeneration++;
      imgElem.style.opacity = '1';
      imgElem.style.transform = 'scale(1)';
      await window.DatAssets.setImage(imgElem, animalAssetList[0]);
    }
  }

  // 共用的動物圖片更新與動畫函式
  function updateAnimalImage(nextAssetUrl) {
    const imgElem = element.querySelector('#animal-image, [data-ui="animal-image"], .animal-image');
    if (imgElem) {
      const imageGeneration = ++animalImageGeneration;
      imgElem.style.transition = 'transform 0.2s ease-in-out, opacity 0.2s ease-in-out';
      imgElem.style.opacity = '0.2';
      imgElem.style.transform = 'scale(0.6)';

      // 升級素材載入失敗時，保留目前圖片，避免貓圖片被預設兔子圖片取代。
      const currentImage = imgElem.getAttribute('src') || 'assets/animals/rabbit.png';
      window.DatAssets.setImage(imgElem, nextAssetUrl, currentImage).then(() => {
        if (imageGeneration !== animalImageGeneration) return;
        imgElem.style.opacity = '1';
        imgElem.style.transform = 'scale(1)';
      });
    }
  }

  // 升級時切換至下一個動物素材。達到上限後維持最高等級。
  function switchToNextAnimal() {
    if (!animalAssetList || animalAssetList.length <= 1) return;
    if (currentAssetIndex < animalAssetList.length - 1) {
      currentAssetIndex++;
      console.log(`🎉 [P${playerIndex + 1} 升級] 切換至素材 (${currentAssetIndex + 1}/${animalAssetList.length}): ${animalAssetList[currentAssetIndex]}`);
      updateAnimalImage(animalAssetList[currentAssetIndex]);
    }
  }

  function loadStageQuestions() {
    questions = isPractice ? practiceQuestions(PRACTICE_QUESTIONS) : [window.DatQuestions.randomQuestion()];
  }

  function startPractice() {
    isPractice = true;
    stageCount = PRACTICE_STAGES;
    currentStage = 1;
    getState().playerPracticeFinished[playerIndex] = false;
    questions = practiceQuestions(PRACTICE_QUESTIONS);
    stageDeadline = 0;

    resetPlayerState(true);
    $('field').dataset.mode = 'practice';$('results').hidden = true;
    $('question-type').textContent = '等待瞄準';
    $('question-text').textContent = '—';
    $('time-text').textContent = '尚未開始';
    $('time-fill').style.width = '100%';
    $('feedback').textContent = `任一位玩家把準心移到動物身上，雙方同時開始（按 ${answerLabel} 作答）`;
    $('animal').dataset.result = '';
    enableAnswers(false);
    updateProgress(); renderPositions();
  }

  let saver;
  function showSaveStatus({ status, message, retryable }) {
    $('save-status').textContent = message;
    $('retry-save').hidden = !retryable;
    $('retry-save').disabled = status === 'saving';
    getState().refreshSaveControls();
  }
  $('retry-save').addEventListener('click', () => saver.retry());

  // startStage 為 4 時是後半那一局：統計從 0 開始，只算第 4～6 關。
  function startGame(startStage = 1) {
    saver = window.DatSave.create({ url: `${window.resolveApiBase()}/sessions`, onChange: showSaveStatus, player: playerIndex + 1 });
    $('save-status').textContent = '';
    $('retry-save').hidden = true;

    isPractice = false;
    stageCount = TOTAL_STAGES;
    currentStage = startStage;
    clearedMidBreak = false;
    startTimeMs = window.WebGameRuntime.now();
    
    score = wrong = offTarget = timedOut = elapsed = 0;
    stageHits = [];
    levelAccuracies = [];
    reactionSamples = [];
    activeMs = 0;
    focusMs = 0;
    midStageStats = null;

    loadStageQuestions();
    totalStageQuestionsCount = 0;
    stageDeadline = 0;
    
    resetPlayerState(false);
    
    $('field').dataset.mode = 'game';$('results').hidden = true;
    $('pause').disabled = false;
    $('pause').textContent = '暫停';
    $('question-type').textContent = '等待瞄準';
    $('question-text').textContent = '—';
    $('time-text').textContent = '尚未開始';
    $('time-fill').style.width = '100%';
    $('feedback').textContent = '任一位玩家把準心移到動物身上，雙方同時開始';
    $('animal').dataset.result = '';
    enableAnswers(false);
    updateProgress(); renderPositions();
  }

  function resetPlayerState(resetScore = true, resetAnimal = true) {
    if (resetScore) {
      score = wrong = offTarget = timedOut = 0;
    }
    index = 0;
    
    // 重新開始遊戲或練習時，重置動物升級狀態。換關時保留動物等級。
    if (resetAnimal) {
      assetsTracker.startRound();
      consecutiveCorrect = 0;
      currentAssetIndex = 0;
      if (animalAssetList.length > 0) {
        const imgElem = element.querySelector('#animal-image, [data-ui="animal-image"], .animal-image');
        if (imgElem) {
          animalImageGeneration++;
          imgElem.style.opacity = '1';
          imgElem.style.transform = 'scale(1)';
          window.DatAssets.setImage(imgElem, animalAssetList[0]);
        }
      }
    }

    submitted = false;
    paused = false;
    phase = 'aiming';
    lastTime = undefined;
    keys.clear(); pointerDirections.clear();
    aim = { x: 25, y: 50 };
    animal = { x: 55, y: 50, vx: 1, vy: .7 };
  }

  function updateProgress() {
    $('score').textContent = `${score} 分`;
    if (isPractice) {
      $('round').textContent = `第 ${Math.min(index + 1, questions.length)} / ${questions.length} 題 (練習關卡)`;
      $('progress').setAttribute('aria-valuemax', questions.length);
      $('progress').setAttribute('aria-valuenow', index);$('progress-fill').style.height = `${questions.length ? (index / questions.length) * 100 : 0}%`;
      return;
    }
    const left = stageDeadline
      ? Math.max(0, Math.ceil((stageDeadline - window.WebGameRuntime.now()) / 1000))
      : STAGE_MS / 1000;
    const used = stageDeadline ? Math.min(STAGE_MS, window.WebGameRuntime.now() - (stageDeadline - STAGE_MS)) : 0;
    const ratio = ((currentStage - 1) + used / STAGE_MS) / stageCount;
    $('round').textContent = `第 ${index + 1} 題・剩餘 ${left} 秒（第 ${currentStage} / ${stageCount} 關）`;
    $('progress').setAttribute('aria-valuemax', 100);
    $('progress').setAttribute('aria-valuenow', Math.round(ratio * 100));$('progress-fill').style.height = `${Math.min(100, ratio * 100)}%`;
  }

  function enableAnswers(enabled) {
    answerButtons.forEach((button) => { button.disabled = !enabled; });
  }

  function renderPositions() {
    for (const [id, position] of [['animal', animal], ['crosshair', aim]]) {
      $(id).style.left = `${position.x}%`;
      $(id).style.top = `${position.y}%`;
    }
  }

  function isOnAnimal() {
    return window.DatAssets.isOnAnimal($('field'), $('animal'), $('animal-image') || element.querySelector('.animal-image'), aim);
  }

  function answerLimitMs() {
    // 修正每關最後一秒連續產生多題的問題。
    return ROUND_MS;
  }

  function showQuestion() {
    if (!isPractice && !stageDeadline) stageDeadline = window.WebGameRuntime.now() + STAGE_MS;
    phase = 'answer'; elapsed = 0; submitted = false;
    const q = questions[index];
    $('question-type').textContent = q.type;
    $('question-text').textContent = q.text;
    $('question-text').style.color = q.color;
    $('animal').dataset.result = '';$('feedback').textContent = `題目正確按 ${answerLabel}；不正確則不按`;
    enableAnswers(true); updateClock(); updateProgress();
  }

  function updateClock() {
    const limit = Math.max(answerLimitMs(), 1);
    $('time-text').textContent = `${Math.max(0, (limit - elapsed) / 1000).toFixed(1)} 秒`;
    $('time-fill').style.width = `${Math.max(0, (1 - elapsed / limit) * 100)}%`;
  }

  // 遊戲時鐘暫停時（例如確認離開後正在存檢查點、視窗太小）不接受作答與移動，分數不能再變。
  const runtimePaused = () => Boolean(window.WebGameRuntime?.paused);

  function answer() {
    if (phase !== 'answer' || paused || runtimePaused() || document.hidden || submitted || elapsed >= answerLimitMs()) return;
    submitted = true;
    recordResult(true);
    enableAnswers(false);
  }

  function recordResult(pressed) {
    const correct = pressed === questions[index].answer;
    const onTarget = isOnAnimal();
    const isSuccess = correct && onTarget;
    const hadStreak = consecutiveCorrect > 0;
    let message;
    // 只有實際按鍵才有反應時間；「不要按」的等待與漏答不列入平均
    if (pressed) reactionSamples.push(elapsed);

    if (isSuccess) {
      consecutiveCorrect++;
      score++;
      message = pressed ? '瞄準且答對！＋1 分' : '正確等待且保持瞄準！＋1 分';

      // 連續答對 STREAK_TO_EVOLVE 題後升級動物。達到上限後維持最高等級。
      if (consecutiveCorrect % STREAK_TO_EVOLVE === 0) {
        if (currentAssetIndex < animalAssetList.length - 1) {
          message += ` 🎉 連續答對 ${consecutiveCorrect} 題！變身新動物！`;
          switchToNextAnimal();
        } else {
          message += ` 🎉 連續答對 ${consecutiveCorrect} 題！維持最高級動物狀態！`;
        }
      } else if (currentAssetIndex < animalAssetList.length - 1) {
        message += `（再連續答對 ${STREAK_TO_EVOLVE - consecutiveCorrect % STREAK_TO_EVOLVE} 題變身）`;
      }
    } else {
      // 作答失敗時只重置連擊數，保留目前動物。
      consecutiveCorrect = 0;

      if (!pressed && !correct) {
        timedOut++;
        wrong++;
        message = `漏答：正確的題目要按 ${answerLabel}`;
      } else if (!correct) {
        wrong++; message = '誤按：不正確的題目不需要按鍵';
      } else if (!onTarget) {
        offTarget++; message = '判斷正確，但準心未對到動物，不計分';
      }
      if (hadStreak) message += '（連擊歸零）';
    }

    $('animal').dataset.result = isSuccess ? 'correct' : 'wrong';
    window.WebGameAudio?.[isSuccess ? 'playCorrect' : 'playWrong']();
    $('feedback').textContent = message;
    stageHits.push(Boolean(isSuccess));
    updateProgress();
  }

  function commitStageAccuracy() {
    if (isPractice || !stageHits.length) return;
    const hits = stageHits.filter(Boolean).length;
    levelAccuracies[currentStage - 1] = hits / stageHits.length;
    stageHits = [];
  }

  // 目前累計的統計。at 是取樣時的遊戲時間。
  function statsSnapshot() {
    return {
      score, wrong, offTarget, activeMs, focusMs,
      reactionSamples: [...reactionSamples],
      at: window.WebGameRuntime.now(),
    };
  }

  // 動物追擊令的成績使用 DAT 寫入。素材 API 也使用 DAT 查詢。
  function datStats(stage, stats, durationMs) {
    const metrics = sessionMetrics(stats);
    return [
      { apiname: 'DAT_correct', value: stats.score },
      { apiname: 'DAT_wrong', value: stats.wrong },
      { apiname: 'DAT_accuracy', value: metrics.accuracy },
      { apiname: 'DAT_duration', value: durationMs },
      { apiname: 'DAT_stage', value: stage },
      { apiname: 'DAT_levelAccuracy', value: levelAccuracyText(stage) },
      { apiname: 'DAT_avgReactionMs', value: metrics.avgReactionMs },
      { apiname: 'DAT_questionCount', value: metrics.questionCount },
      { apiname: 'DAT_aimRatio', value: metrics.aimRatio },
      { apiname: 'DAT_focusMs', value: metrics.focusMs },
    ];
  }

  function sessionMetrics({ score, wrong, offTarget, reactionSamples, activeMs, focusMs }) {
    const questionCount = score + wrong + offTarget;
    // 沒有任何作答記錄時是 null（而不是 0），讓老師後台顯示「—」而非「0.0秒」。
    const avgReactionMs = reactionSamples.length
      ? reactionSamples.reduce((sum, value) => sum + value, 0) / reactionSamples.length
      : null;
    return {
      questionCount,
      avgReactionMs,
      aimRatio: activeMs > 0 ? focusMs / activeMs : 0,
      focusMs,
      accuracy: questionCount ? score / questionCount : 0,
    };
  }

  // 沒玩的關卡（後半那一局的第 1～3 關）是空位，要濾掉，否則 join 會產生 ",,,a,b,c"。
  function levelAccuracyText(stage) {
    return levelAccuracies
      .slice(0, stage)
      .filter((value) => value != null)
      .map((value) => Number(value.toFixed(4)))
      .join(',');
  }

  function beginNextStage() {
    currentStage++;
    stageDeadline = 0;
    resetPlayerState(false, false);
    loadStageQuestions();

    $('question-type').textContent = `第 ${currentStage} 關過場`;
    $('question-text').textContent = '🎯 請移動準心重新瞄準動物';
    $('question-text').style.color = '#a253d5';
    $('time-text').textContent = '尚未開始';
    $('time-fill').style.width = '100%';
    $('feedback').textContent = `恭喜通過第 ${currentStage - 1} 關！請重新瞄準動物`;
    $('animal').dataset.result = '';
    enableAnswers(false);
    updateProgress();
    renderPositions();
  }

  function endQuestion() {
    if (phase !== 'answer') return;
    phase = 'resolving';
    if (!submitted) recordResult(false);
    const message = $('feedback').textContent;
    index++;
    updateProgress();

    const stageOver = !isPractice && stageDeadline && window.WebGameRuntime.now() >= stageDeadline - 20;
    if (!stageOver && (isPractice ? index < questions.length : true)) {
      if (!isPractice && index >= questions.length) {
        questions.push(window.DatQuestions.randomQuestion());
      }
      if (index < questions.length) {
        showQuestion();
        $('feedback').textContent = `上一題：${message}`;
        return;
      }
    }

    commitStageAccuracy();
    if (!isPractice && currentStage === 3) {
      midStageStats = statsSnapshot();
      // 到中場就先送自己的第 3 關，之後直接關掉頁面也保得住前三關。
      void saveRun(3);
    }
    if (isPractice) {
      finishPractice();
    } else if (currentStage < stageCount) {
      if (currentStage === 3 && !clearedMidBreak) {
        phase = 'mid_break';
        enableAnswers(false);
        $('feedback').textContent = '第 3 關已結束，等待另一位玩家';
        getState().waitForMidBreak(playerIndex, () => {
          clearedMidBreak = true;
          beginNextStage();
        });
        return;
      }
      phase = 'stage_clear';
      enableAnswers(false);
      $('feedback').textContent = `第 ${currentStage} 關已結束，等待另一位玩家`;
      getState().waitForStageClear(playerIndex, currentStage, () => {
        beginNextStage();
      });
    } else {
      finishGame();
    }
  }

  function finishPractice() {
    phase = 'practice_done';
    enableAnswers(false);
    $('question-type').textContent = '【練習完成】';
    $('question-text').textContent = '練習完成';
    $('question-text').style.color = '#328647';
    $('feedback').textContent = '練習結束。這段不會寫入進度。';
  }

  async function finishGame() {
    phase = 'finished';
    endTimeMs = window.WebGameRuntime.now();
    keys.clear(); pointerDirections.clear();

    const answered = Math.max(score + wrong + offTarget, 1);
    const accuracyValue = parseFloat((score / answered).toFixed(2));

    $('pause').disabled = true;
    $('final-score').textContent = `${score} / ${answered} 分`;
    // wrong 含漏答（成績與題數都以它計算，不能改），畫面上的「誤按」要扣掉漏答。
    $('summary').textContent = `累計誤按 ${wrong - timedOut} 題・未瞄準 ${offTarget} 題・漏答 ${timedOut} 題`;
    $('accuracy').textContent = `總得分率 ${Math.round(accuracyValue * 100)}%`;
    $('results').hidden = false;
    window.WebGameAudio?.playComplete();

    await saveRun(stageCount);
  }

  function move(delta) {
    if (paused) return;
    const directions = new Set([...keys].map((key) => bindings[key]).concat([...pointerDirections.values()]));
    let dx = Number(directions.has('right')) - Number(directions.has('left'));
    let dy = Number(directions.has('down')) - Number(directions.has('up'));
    const length = Math.hypot(dx, dy) || 1;
    const field = $('field').getBoundingClientRect();
    const ratio = field.width / field.height;
    aim.x = Math.max(2, Math.min(98, aim.x + dx / length * AIM_SPEED * delta / 1000));
    aim.y = Math.max(5, Math.min(95, aim.y + dy / length * AIM_SPEED * ratio * delta / 1000));
    if (phase === 'answer') {
      animal.motion = (animal.motion || 0) + ANIMAL_SPEED * delta / 1000 / 30;
      animal.x = 55 + 28 * Math.sin(animal.motion);
      animal.y = 50 + 15 * Math.sin(animal.motion * .8);
    }
    renderPositions();
  }

  function tick(time) {
    const delta = lastTime === undefined ? 0 : Math.max(0, time - lastTime);
    lastTime = time;
    if (!paused && !document.hidden && ['aiming', 'answer'].includes(phase)) {
      activeMs += delta;
      if (isOnAnimal()) focusMs += delta;
      let remaining = Math.min(delta, 5000);
      while (remaining > 0) { const step = Math.min(remaining, 20); move(step); remaining -= step; }
      if (phase === 'aiming') {
        if (isOnAnimal()) getState().syncStart(playerIndex);
      } else if (phase === 'answer') {
        elapsed = Math.min(answerLimitMs(), elapsed + delta);
        updateClock();
        

        // 修正每關最後一秒連續產生多題的問題。
        const isStageTimeout = !isPractice && stageDeadline && window.WebGameRuntime.now() >= stageDeadline;
        if (elapsed >= answerLimitMs() || isStageTimeout) {
          endQuestion();
        }
      }
      if (!isPractice && (phase === 'aiming' || phase === 'answer')) updateProgress();
    }
    requestAnimationFrame(tick);
  }

  $('answer-true').addEventListener('click', answer);$('restart').addEventListener('click', () => getState().restartSession());

  function clearInput() { keys.clear(); pointerDirections.clear(); lastTime = undefined; }
  window.addEventListener('blur', clearInput);
  document.addEventListener('visibilitychange', clearInput);
  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.target?.disabled) return;
    if (bindings[event.code] && ['aiming', 'answer'].includes(phase) && !paused && !runtimePaused()) {
      event.preventDefault(); keys.add(event.code);
    }
    if (answerCodes.includes(event.code)) {
      // 返回與離開按鈕使用瀏覽器原生的 Space／Enter 行為，不觸發遊戲作答。
      if (event.target?.dataset?.ui === 'back-home' || event.target?.id === 'leave-btn') return;
      event.preventDefault();
      if (!event.repeat) {
        if (phase === 'finished' && event.target === $('restart')) getState().restartSession();
        else answer();
      }
    }
  });

  document.addEventListener('keyup', (event) => keys.delete(event.code));
  element.querySelectorAll('[data-move]').forEach((button) => {
    button.addEventListener('pointerdown', (event) => {
      if (paused || runtimePaused() || !['aiming', 'answer'].includes(phase)) return;
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      pointerDirections.set(event.pointerId, button.dataset.move);
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      button.addEventListener(name, (event) => pointerDirections.delete(event.pointerId));
    }
  });

  function completedStages() {
    if (isPractice || phase === 'practice_done') return 0;
    if (phase === 'finished') return stageCount;
    if (phase === 'mid_break' || phase === 'stage_clear') return currentStage;
    return Math.max(0, currentStage - 1);
  }

  async function saveRun(stage) {
    const isP1 = playerIndex === 0;
    const studentKey = sessionStorage.getItem(isP1 ? 'student1_key' : 'student2_key') || '';
    const schoolKey = sessionStorage.getItem(isP1 ? 'student1_school' : 'student2_school');
    const gradeKey = sessionStorage.getItem(isP1 ? 'student1_grade' : 'student2_grade');
    const caseId =
      sessionStorage.getItem(isP1 ? 'student1_case' : 'student2_case') ||
      (studentKey.includes('_') ? studentKey.slice(studentKey.indexOf('_') + 1) : studentKey);
    if (!gradeKey || !caseId || !schoolKey) {
      console.warn('找不到登入學生資料，成績不送出');
      return;
    }
    const currentDay = parseInt(
      sessionStorage.getItem(isP1 ? 'student1_day' : 'student2_day')
        || (isP1 ? sessionStorage.getItem('current_day') : '')
        || '1',
      10
    );
    // 第 4–5 關離開時存的是第 3 關檢查點，統計停在第 3 關結束，不含之後的作答
    const stats = stage === 3 && midStageStats ? midStageStats : statsSnapshot();
    const startedAt = startTimeMs || stats.at;
    return saver.save(stage, {
      lessonId: '1140908_DAT',
      data: {
        grade: gradeKey,
        caseId,
        school: schoolKey,
        currentDay,
        startTime: window.WebGameRuntime.toWallTime(startedAt),
        endTime: window.WebGameRuntime.toWallTime(stats.at),
        mode: 'double',
        pairId: getState().currentGamePairId,
        stats: datStats(stage, stats, stats.at - startedAt),
        assets: assetsTracker.snapshot(),
      },
    }, playerIndex + 1);
  }

  return {
    startPractice,
    startGame,
    tick,
    completedStages,
    saveRun,
    // 離開流程等待最終成績存檔。每次向 saver 查詢目前狀態。
    // 重試成功時回傳 true。重試進行中則等待結果。同一關不會重送。
    whenSaved: () => (phase === 'finished' && saver ? saveRun(stageCount) : Promise.resolve()),
    canRestart: () => phase === 'finished' && saver?.canRestart(),
    saveStatus: () => saver?.status || 'idle',
    retrySave: () => saver?.retry(),
    // 失敗或結果不明時可以重試。有 submissionId 時，重送不會多寫一筆。
    canRetrySave: () => Boolean(saver?.retryable),
    // main.js 呼叫此函式時，若玩家仍在瞄準階段，則同步開始出題。
    forceStart: () => { if (phase === 'aiming' && !paused) showQuestion(); },
    setAnimalAssets,
    assetsTracker,
    pauseGame: () => { paused = true; },
    resumeGame: () => { paused = false; lastTime = undefined; },
  };
}
