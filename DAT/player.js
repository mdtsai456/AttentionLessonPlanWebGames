// 動物追擊令的一位玩家：移動準心、出題、判定、計時、計分與動物變身。單人一個，雙人兩個；
// 什麼時候換關、存檔與離開由 dat.js 決定。

export const STAGE_COUNT = 6;
const STAGE_MS = 60_000; // 正式遊戲每關 60 秒，也就是 6 題。
const ROUND_MS = 10_000; // 每題固定 10 秒，按了也等滿才換下一題：不該按的題目要等滿，該按的沒按算漏答。
const PRACTICE_QUESTIONS = 2;
const STREAK_TO_EVOLVE = 5; // 連續答對（且準心在動物上）這麼多題，換下一隻動物。
const AIM_SPEED = 45; // 準心每秒移動場地寬度的百分之幾。
const ANIMAL_SPEED = 4;
const MAX_FRAME_MS = 5000;

const percent = (value) => `${value}%`;

/**
 * @param {object} options
 * @param {HTMLElement} options.root 這位玩家的畫面，元素用 data-ui 標名稱。
 * @param {Record<string, 'up'|'down'|'left'|'right'>} options.moveKeys event.code → 準心方向。
 * @param {string[]} options.answerKeys 作答鍵的 event.code。
 * @param {string} options.answerLabel 作答鍵在畫面上的名稱。
 * @param {string} options.startHint 每關開始前的提示：怎樣才會開始出題。
 * @param {(stage: number) => void} options.onStageEnd 一關（或練習）結束；接著要呼叫 beginStage() 或 finish()。
 */
export function createPlayer({ root, moveKeys, answerKeys, answerLabel, startHint, onStageEnd }) {
  const ui = (name) => root.querySelector(`[data-ui="${name}"]`);
  const field = ui('field');
  const animalBox = ui('animal');
  const animalImage = ui('animal-image');
  const assets = window.WebGameAssetsUsed.createTracker();
  const now = () => window.WebGameRuntime.now();

  // loading → aiming（等準心對到動物）→ answer … → stage_over → aiming … → finished
  let phase = 'loading';
  let practice = false;
  let question = null;
  let answered = false;
  let elapsed = 0;

  // 整局的成績。wrong 含漏答；offTarget 是判斷正確但準心沒對到動物。
  let startedAt = 0;
  let score = 0;
  let wrong = 0;
  let missed = 0;
  let offTarget = 0;
  let reactionSamples = [];
  let activeMs = 0;
  let focusMs = 0;
  let levelAccuracies = [];
  // 每關結束時的成績快照：檢查點只送到那一關為止，不混入之後的題目與時間。
  let stageSnapshots = [];

  let stage = 1;
  let stageDeadline = 0; // 第一題出現才起算，之前是 0。
  let stageQuestion = 0;
  let stageHits = 0;

  let aim = { x: 0, y: 0 };
  let animal = { x: 0, y: 0 };
  let motion = 0;
  let lastFrame;
  const heldKeys = new Set();
  const heldButtons = new Map(); // pointerId → 方向

  let animals = [];
  let animalIndex = 0;
  let streak = 0;

  const questionCount = () => score + wrong + offTarget;
  const inPlay = () => phase === 'aiming' || phase === 'answer';
  // 遊戲暫停時（例如確定離開、成績還在送）不收操作，免得存檔期間分數還在變。
  const acceptsInput = () => inPlay() && !window.WebGameRuntime.paused;
  const isOnAnimal = () => window.DatAssets.isOnAnimal(field, animalBox, animalImage, aim);

  // --- 畫面 ---

  function setFeedback(message) {
    ui('feedback').textContent = message;
  }

  function showQuestion({ type, text, color = '', outline = false }) {
    ui('question-type').textContent = type;
    ui('question-text').textContent = text;
    ui('question-text').style.color = color;
    ui('question-text').classList.toggle('is-outlined', outline);
  }

  function updateProgress() {
    ui('score').textContent = `${score} 分`;
    let done;
    if (practice) {
      const shown = Math.min(stageQuestion + 1, PRACTICE_QUESTIONS);
      ui('round').textContent = `第 ${shown} / ${PRACTICE_QUESTIONS} 題 (練習關卡)`;
      done = stageQuestion / PRACTICE_QUESTIONS;
    } else {
      const remaining = stageDeadline ? Math.max(0, stageDeadline - now()) : STAGE_MS;
      ui('round').textContent = `第 ${stageQuestion + 1} 題・剩餘 ${Math.ceil(remaining / 1000)} 秒（第 ${stage} / ${STAGE_COUNT} 關）`;
      done = (stage - remaining / STAGE_MS) / STAGE_COUNT;
    }
    ui('progress-fill').style.height = percent(done * 100);
    ui('progress').setAttribute('aria-valuenow', Math.round(done * 100));
  }

  function updateClock() {
    ui('time-text').textContent = `${((ROUND_MS - elapsed) / 1000).toFixed(1)} 秒`;
    ui('time-fill').style.width = percent((1 - elapsed / ROUND_MS) * 100);
  }

  function renderPositions() {
    for (const [element, position] of [[animalBox, animal], [ui('crosshair'), aim]]) {
      element.style.left = percent(position.x);
      element.style.top = percent(position.y);
    }
  }

  // --- 動物 ---

  /** 查這位學生的動物圖並載好第一張。載不到的那張換成內建兔子，之後「再玩一次」也用它。 */
  async function loadAnimals(slot) {
    window.DatAssets.trackImage(animalImage, assets);
    animals = await window.DatAssets.fetchAnimals(slot, assets);
    animals[0] = await window.DatAssets.setImage(animalImage, animals[0]);
    preloadNextAnimal();
  }

  /** 先把下一級的動物圖載好，升級時馬上換得上。 */
  function preloadNextAnimal() {
    const next = animals[animalIndex + 1];
    if (next) void window.DatAssets.preload(next);
  }

  async function evolve() {
    animalIndex += 1;
    animalImage.classList.add('evolving');
    // 下一張載不到時保留目前這張，不退回兔子。
    await window.DatAssets.setImage(animalImage, animals[animalIndex], animalImage.getAttribute('src'));
    animalImage.classList.remove('evolving');
    preloadNextAnimal();
  }

  // --- 一局 ---

  /** 開新的一局或練習。startStage 是起始關；同一個課次已完成前半時從第 4 關開始，統計只算後半。 */
  function start({ practice: isPractice = false, startStage = 1 } = {}) {
    practice = isPractice;
    startedAt = now();
    score = wrong = missed = offTarget = activeMs = focusMs = streak = animalIndex = 0;
    reactionSamples = [];
    levelAccuracies = [];
    stageSnapshots = [];
    assets.startRound();
    animalImage.classList.remove('evolving');
    void window.DatAssets.setImage(animalImage, animals[0]);
    field.dataset.mode = practice ? 'practice' : 'game';
    showResults(false);
    beginStage(startStage, startHint);
  }

  /** 換到 nextStage，準心對到動物（isAimed）之後才開始出題（ask）。動物等級與連擊留著。 */
  function beginStage(nextStage, feedback = `恭喜通過第 ${nextStage - 1} 關！${startHint}`) {
    stage = nextStage;
    stageDeadline = 0;
    stageQuestion = 0;
    stageHits = 0;
    phase = 'aiming';
    aim = { x: 25, y: 50 };
    animal = { x: 55, y: 50 };
    motion = 0;
    releaseControls();
    renderPositions();
    animalBox.dataset.result = '';
    showQuestion({ type: '等待瞄準', text: '—' });
    ui('time-text').textContent = '尚未開始';
    ui('time-fill').style.width = '100%';
    setFeedback(feedback);
    updateProgress();
  }

  /** 出下一題。previous 是上一題的判定，留在畫面上讓學生看得到。 */
  function ask(previous = '') {
    if (practice) {
      question = window.DatQuestions.practiceQuestions(PRACTICE_QUESTIONS)[stageQuestion];
    } else {
      question = window.DatQuestions.randomQuestion();
      stageDeadline ||= now() + STAGE_MS;
    }
    phase = 'answer';
    elapsed = 0;
    answered = false;
    showQuestion(question);
    animalBox.dataset.result = '';
    setFeedback(previous ? `上一題：${previous}` : `題目正確按 ${answerLabel}；不正確則不按`);
    ui('answer-true').disabled = false;
    updateClock();
    updateProgress();
  }

  function answer() {
    if (phase !== 'answer' || answered || !acceptsInput()) return;
    answered = true;
    ui('answer-true').disabled = true;
    judge(true);
  }

  function judge(pressed) {
    const correct = pressed === question.answer;
    const hit = correct && isOnAnimal();
    // 只有按下去才有反應時間；等滿 10 秒的題目不列入平均。
    if (pressed) reactionSamples.push(elapsed);

    let message;
    if (hit) {
      score += 1;
      stageHits += 1;
      streak += 1;
      message = (pressed ? '瞄準且答對！＋1 分' : '正確等待且保持瞄準！＋1 分') + streakHint();
      if (streak % STREAK_TO_EVOLVE === 0 && animalIndex < animals.length - 1) void evolve();
    } else {
      if (correct) {
        offTarget += 1;
        message = '判斷正確，但準心未對到動物，不計分';
      } else {
        wrong += 1;
        if (!pressed) missed += 1;
        message = pressed ? '誤按：不正確的題目不需要按鍵' : `漏答：正確的題目要按 ${answerLabel}`;
      }
      // 只有連擊歸零，已經換成的動物留著。
      if (streak) message += '（連擊歸零）';
      streak = 0;
    }

    animalBox.dataset.result = hit ? 'correct' : 'wrong';
    window.WebGameAudio?.[hit ? 'playCorrect' : 'playWrong']();
    setFeedback(message);
    updateProgress();
  }

  function streakHint() {
    const canEvolve = animalIndex < animals.length - 1;
    const remaining = STREAK_TO_EVOLVE - streak % STREAK_TO_EVOLVE;
    if (remaining === STREAK_TO_EVOLVE) {
      return ` 🎉 連續答對 ${streak} 題！${canEvolve ? '變身新動物！' : '維持最高級動物狀態！'}`;
    }
    return canEvolve ? `（再連續答對 ${remaining} 題變身）` : '';
  }

  function endQuestion() {
    if (!answered) judge(false);
    stageQuestion += 1;
    // 留 20 毫秒的餘裕：第 6 題剛好在關卡截止的那一格結束時，不再多出一題。
    const stageOver = practice ? stageQuestion === PRACTICE_QUESTIONS : now() >= stageDeadline - 20;
    if (stageOver) endStage();
    else ask(ui('feedback').textContent);
  }

  function endStage() {
    phase = 'stage_over';
    ui('answer-true').disabled = true;
    levelAccuracies[stage - 1] = stageHits / stageQuestion;
    stageSnapshots[stage] = takeSnapshot();
    onStageEnd(stage);
  }

  /** 打完最後一關或練習：顯示結果。 */
  function finish() {
    phase = 'finished';
    const total = questionCount();
    ui('result-title').textContent = practice ? '練習結束' : '挑戰完成！';
    ui('final-score').textContent = `${score} / ${total} 分`;
    ui('summary').textContent = `誤按 ${wrong - missed} 題・判斷正確但未瞄準 ${offTarget} 題・漏答 ${missed} 題`;
    ui('accuracy').textContent = `得分率 ${Math.round(score / total * 100)}%`;
    if (practice) setFeedback('練習結束。這段不會寫入進度。');
    showResults(true);
    window.WebGameAudio?.playComplete();
  }

  // 結果畫面開著時，後面的方向與作答按鈕不能用 Tab 選到。
  function showResults(shown) {
    const results = ui('results');
    results.hidden = !shown;
    for (const other of results.parentElement.children) other.inert = shown && other !== results;
  }

  // --- 成績 ---

  function takeSnapshot() {
    return {
      score, wrong, activeMs, focusMs,
      questionCount: questionCount(),
      reactionSamples: [...reactionSamples],
      levelAccuracies: [...levelAccuracies],
      endedAt: now(),
    };
  }

  /** 到第 stageCount 關為止的成績：牆上時間 startTime、endTime 與 stats。那一關還沒結束就算到現在。 */
  function checkpoint(stageCount) {
    const snapshot = stageSnapshots[stageCount] ?? takeSnapshot();
    const { questionCount: total, reactionSamples: samples } = snapshot;
    const { toWallTime } = window.WebGameRuntime;
    const stats = {
      correct: snapshot.score,
      wrong: snapshot.wrong,
      accuracy: total ? snapshot.score / total : 0,
      duration: snapshot.endedAt - startedAt,
      stage: stageCount,
      // 沒玩的關卡（後半那一局的第 1～3 關）是空位，要濾掉。
      levelAccuracy: snapshot.levelAccuracies.filter((value) => value !== undefined)
        .map((value) => Number(value.toFixed(4))).join(','),
      // 沒有任何作答記錄時是 null（而不是 0），讓老師後台顯示「—」而非「0.0秒」。
      avgReactionMs: samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : null,
      questionCount: total,
      aimRatio: snapshot.activeMs ? snapshot.focusMs / snapshot.activeMs : 0,
      focusMs: snapshot.focusMs,
    };
    return {
      startTime: toWallTime(startedAt),
      endTime: toWallTime(snapshot.endedAt),
      stats: Object.entries(stats).map(([name, value]) => ({ apiname: `DAT_${name}`, value })),
    };
  }

  // --- 每一格畫面 ---

  function move(ms) {
    const directions = new Set([...[...heldKeys].map((code) => moveKeys[code]), ...heldButtons.values()]);
    const dx = Number(directions.has('right')) - Number(directions.has('left'));
    const dy = Number(directions.has('down')) - Number(directions.has('up'));
    const length = Math.hypot(dx, dy) || 1;
    const { width, height } = field.getBoundingClientRect();
    const step = AIM_SPEED * ms / 1000 / length;
    aim.x = Math.max(2, Math.min(98, aim.x + dx * step));
    aim.y = Math.max(5, Math.min(95, aim.y + dy * step * width / height));
    if (phase === 'answer') {
      motion += ANIMAL_SPEED * ms / 1000 / 30;
      animal.x = 55 + 28 * Math.sin(motion);
      animal.y = 50 + 15 * Math.sin(motion * .8);
    }
    renderPositions();
  }

  /** 每一格呼叫一次；time 是 requestAnimationFrame 給的時間。 */
  function tick(time) {
    const delta = lastFrame === undefined ? 0 : Math.max(0, time - lastFrame);
    lastFrame = time;
    if (document.hidden || !inPlay()) return;
    activeMs += delta;
    if (isOnAnimal()) focusMs += delta;
    move(Math.min(delta, MAX_FRAME_MS));
    if (phase === 'answer') {
      elapsed = Math.min(ROUND_MS, elapsed + delta);
      updateClock();
      if (elapsed === ROUND_MS || (stageDeadline && now() >= stageDeadline)) endQuestion();
    }
    if (inPlay()) updateProgress();
  }

  // --- 操作 ---

  function releaseControls() {
    heldKeys.clear();
    heldButtons.clear();
  }

  // 離開視窗的期間不算進下一格的時間。
  function loseFocus() {
    releaseControls();
    lastFrame = undefined;
  }

  window.addEventListener('blur', loseFocus);
  document.addEventListener('visibilitychange', loseFocus);
  window.addEventListener('webgame:pause', releaseControls);
  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing || !acceptsInput()) return;
    if (moveKeys[event.code]) {
      event.preventDefault();
      heldKeys.add(event.code);
    } else if (answerKeys.includes(event.code) && !event.target.closest('#leave-btn, [data-action]')) {
      // 焦點在「離開」這類按鈕上時，空白鍵／Enter 是按那顆按鈕，不是作答。
      event.preventDefault();
      if (!event.repeat) answer();
    }
  });
  document.addEventListener('keyup', (event) => heldKeys.delete(event.code));
  // 按下就作答，和鍵盤（keydown）同一個時機：等放開（click）才算的話，觸控與滑鼠的反應時間會多出按住的那一段，
  // 雙人同時按時第二根手指也不會有 click。不是指標按出來的 click（輔助工具，detail 是 0）照常作答。
  ui('answer-true').addEventListener('pointerdown', (event) => { if (event.button === 0) answer(); });
  ui('answer-true').addEventListener('click', (event) => { if (event.detail === 0) answer(); });
  root.querySelectorAll('[data-move]').forEach((button) => {
    button.addEventListener('pointerdown', (event) => {
      if (!acceptsInput()) return;
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      heldButtons.set(event.pointerId, button.dataset.move);
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      button.addEventListener(name, (event) => heldButtons.delete(event.pointerId));
    }
  });

  return {
    ask,
    /** 這一局看到的動物圖與改用內建的原因，成績的 data.assets（#154）。 */
    assetsSnapshot: () => assets.snapshot(),
    beginStage,
    checkpoint,
    /** 已結束的最後一關。 */
    completedStages: () => (phase === 'stage_over' || phase === 'finished' ? stage : stage - 1),
    finish,
    /** 還沒開始出題，而且準心已對到動物。 */
    isAimed: () => phase === 'aiming' && isOnAnimal(),
    getState: () => ({ phase, question, stage, score, missed, streak, animalIndex, questionCount: questionCount() }),
    loadAnimals,
    setFeedback,
    start,
    tick,
  };
}
