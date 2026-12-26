// 動物追擊令的一位玩家：移動準心、出題、判定、計時、計分與動物變身。單人一個，雙人兩個；
// 什麼時候換關、存檔與離開由 dat.js 決定。

export const STAGE_COUNT = 6;
const ROUND_MS = 10_000; // 每題固定 10 秒，按了也等滿才換下一題：不該按的題目要等滿，該按的沒按算漏答。
const STAGE_QUESTIONS = 6; // 正式遊戲每關 6 題，也就是 60 秒。關卡數題數，不另外計時：切到別的分頁再回來，每一題還是完整的 10 秒。
const STAGE_MS = STAGE_QUESTIONS * ROUND_MS;
const PRACTICE_QUESTIONS = 2;
const STREAK_TO_EVOLVE = 5; // 連續答對（且準心在動物上）這麼多題，換下一隻動物。
const AIM_SPEED = 45; // 準心每秒移動場地寬度的百分之幾。
const ANIMAL_SPEED = 4;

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
  // 畫面上的元素整局不換，查過一次就留著：每一格都要用。
  const elements = new Map();
  function ui(name) {
    if (!elements.has(name)) elements.set(name, root.querySelector(`[data-ui="${name}"]`));
    return elements.get(name);
  }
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
  // 這一題出現後跳過離開詢問：學生可能不計時地看過題目，不算反應時間。
  let seenUntimed = false;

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

  // 每一格畫面都會呼叫的地方用這兩個寫：內容沒變就不動，不讓瀏覽器每格重新排版或重畫。
  const shown = new Map();
  function changed(key, value) {
    if (shown.get(key) === value) return false;
    shown.set(key, value);
    return true;
  }
  function setText(name, text) {
    if (changed(name, text)) ui(name).textContent = text;
  }

  function updateProgress() {
    setText('score', `${score} 分`);
    // 練習不分關、不倒數，只數到第幾題。
    setText('level-label', practice ? '練習' : '關卡');
    ui('remaining').parentElement.hidden = practice;
    let done;
    if (practice) {
      const shown = Math.min(stageQuestion + 1, PRACTICE_QUESTIONS);
      setText('level', `${shown} / ${PRACTICE_QUESTIONS}`);
      done = stageQuestion / PRACTICE_QUESTIONS;
    } else {
      const remaining = STAGE_MS - stageQuestion * ROUND_MS - elapsed;
      setText('level', `${stage} / ${STAGE_COUNT}`);
      setText('remaining', `${Math.ceil(remaining / 1000)} 秒`);
      done = (stage - remaining / STAGE_MS) / STAGE_COUNT;
    }
    // 進度條整局才長滿一次，取到千分之一就看不出一格一格。
    const height = done.toFixed(3);
    if (changed('progress-fill', height)) ui('progress-fill').style.transform = `scaleY(${height})`;
    const rounded = Math.round(done * 100);
    if (changed('progress', rounded)) ui('progress').setAttribute('aria-valuenow', rounded);
  }

  /** 剩下的作答時間，0 到 1。 */
  function setTimeLeft(ratio) {
    ui('time-fill').style.transform = `scaleX(${ratio})`;
  }

  function updateClock() {
    setText('time-text', `${((ROUND_MS - elapsed) / 1000).toFixed(1)} 秒`);
    setTimeLeft(1 - elapsed / ROUND_MS);
  }

  // 場地的大小。只在大小改變時量，不在每一格量；位置用 transform 移動，每一格都不必重新排版。
  const fieldSize = { width: 0, height: 0 };
  function measureField() {
    ({ width: fieldSize.width, height: fieldSize.height } = field.getBoundingClientRect());
    renderPositions();
  }

  function renderPositions() {
    for (const [element, position] of [[animalBox, animal], [ui('crosshair'), aim]]) {
      const x = position.x / 100 * fieldSize.width;
      const y = position.y / 100 * fieldSize.height;
      element.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    }
  }
  measureField();
  new ResizeObserver(measureField).observe(field);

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
    stageQuestion = 0;
    elapsed = 0;
    stageHits = 0;
    phase = 'aiming';
    aim = { x: 25, y: 50 };
    animal = { x: 55, y: 50 };
    motion = 0;
    releaseControls();
    renderPositions();
    animalBox.dataset.result = '';
    showQuestion({ type: '等待瞄準', text: '—' });
    setText('time-text', '尚未開始');
    setTimeLeft(1);
    setFeedback(feedback);
    updateProgress();
  }

  /** 出下一題。previous 是上一題的判定，留在畫面上讓學生看得到。 */
  function ask(previous = '') {
    question = practice
      ? window.DatQuestions.practiceQuestions(PRACTICE_QUESTIONS)[stageQuestion]
      : window.DatQuestions.randomQuestion();
    phase = 'answer';
    elapsed = 0;
    answered = false;
    seenUntimed = false;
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
    // 漏答（該按沒按）記滿 10 秒；「不要按」而正確等滿的不是反應，不列入平均，跳過離開詢問的那一題也不列入。
    if ((pressed || question.answer) && !seenUntimed) reactionSamples.push(elapsed);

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
    if (stageQuestion === (practice ? PRACTICE_QUESTIONS : STAGE_QUESTIONS)) endStage();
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
    const { width, height } = fieldSize;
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
    if (!inPlay()) return;
    activeMs += delta;
    if (isOnAnimal()) focusMs += delta;
    move(delta);
    if (phase === 'answer') {
      elapsed = Math.min(ROUND_MS, elapsed + delta);
      updateClock();
      if (elapsed === ROUND_MS) endQuestion();
    }
    if (inPlay()) updateProgress();
  }

  // --- 操作 ---

  function releaseControls() {
    heldKeys.clear();
    heldButtons.clear();
  }

  // 視窗失焦的期間不算進下一格的時間（切走分頁由 shared/game-runtime.js 暫停）。
  function loseFocus() {
    releaseControls();
    lastFrame = undefined;
  }

  window.addEventListener('blur', loseFocus);
  window.addEventListener('webgame:pause', releaseControls);
  window.addEventListener('webgame:leave-prompt', () => { seenUntimed = true; });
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
  document.addEventListener('keyup', (event) => {
    heldKeys.delete(event.code);
    // macOS 按著 Command 時放開別的鍵不會有 keyup：Command 放開就當成都放開，準心才不會自己一直滑。
    if (event.key === 'Meta') heldKeys.clear();
  });
  // 按下就作答，和鍵盤（keydown）同一個時機：等放開（click）才算的話，觸控與滑鼠的反應時間會多出按住的那一段，
  // 雙人同時按時第二根手指也不會有 click。不是指標按出來的 click（輔助工具，detail 是 0）照常作答。
  ui('answer-true').addEventListener('pointerdown', (event) => { if (event.button === 0) answer(); });
  ui('answer-true').addEventListener('click', (event) => { if (event.detail === 0) answer(); });
  root.querySelectorAll('[data-move]').forEach((button) => {
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !acceptsInput()) return;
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
