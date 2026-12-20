//=============================================================================
// TGame/single.js / 勇闖迷宮（單人）
// 每個路口使用相同的 T 型背景。按鍵時先切換靠近視角，再切換左轉或右轉視角。
// 角色同時前進並切換為側身。轉場結束後恢復 TGameBack，僅更新牆面物品與題目。
// =============================================================================

const PLAYER_BACK = "img/player1/playerBack.png";
const PLAYER_TURN = {
  left: "img/player1/playerTurnLeft.png",
  right: "img/player1/playerTurnRight.png",
};
const PLAYER_WALK_BACK = Array.from(
  { length: 12 },
  (_, index) => `img/player1/walk/playerBackWalk${String(index + 1).padStart(2, "0")}.png`
);
const PLAYER_WALK_TURN = {
  left: Array.from(
    { length: 5 },
    (_, index) =>
      `img/player1/walkLeft/playerTurnLeftWalk${String(index + 1).padStart(2, "0")}.png`
  ),
  right: Array.from(
    { length: 5 },
    (_, index) =>
      `img/player1/walkRight/playerTurnRightWalk${String(index + 1).padStart(2, "0")}.png`
  ),
};

const scene = document.getElementById("scene");
const bgLayers = document.querySelectorAll(".bg");
const player = document.getElementById("player");
const itemLeft = document.getElementById("item-left");
const itemRight = document.getElementById("item-right");
const playerImg = document.getElementById("player-img");
const playerPlaceholder = document.getElementById("player-placeholder");
const scoreBox = document.getElementById("score-box");
const timerBox = document.getElementById("timer-box");
const promptEl = document.getElementById("prompt");
const feedbackEl = document.getElementById("feedback");
const resultEl = document.getElementById("result");
const resultTitle = document.getElementById("result-title");
const resultScore = document.getElementById("result-score");
const resultHint = document.getElementById("result-hint");
const replayBtn = document.getElementById("replay-btn");
const backBtn = document.getElementById("back-btn");
const levelBox = document.getElementById("level-box");
const stageClearModal = document.getElementById("stage-clear-modal");
const stageClearTitle = document.getElementById("stage-clear-title");
const stageClearText = document.getElementById("stage-clear-text");
const nextStageBtn = document.getElementById("btn-next-stage");
const lobbyBtn = document.getElementById("btn-lobby");
const leaveBtn = document.getElementById("leave-btn");

const state = {
  level: 1,
  // 這一局的起始關：1，或同一個課次已完成前半時的 4（後半那一局）
  firstLevel: 1,
  roundToken: 0,
  levelDeadline: 0,
  questionSeq: 0,
  currentQuestion: null,
  score: 0,
  wrong: 0,
  remaining: TIME_LIMIT_SEC,
  busy: false,
  ready: false,
  pendingCorrect: false,
  playing: false,
  paused: false,
  pausedRemainingMs: 0,
  pausedReactionMs: 0,
  answers: [],
  reactionSamples: [],
  questionShownAt: 0,
  startedAt: 0,
  timerId: null,
  walkTimer: null,
  walkFrame: 0,
  endReason: "",
};

playerImg.addEventListener("error", showPlayerPlaceholder);
playerImg.addEventListener("load", hidePlayerPlaceholder);

// 「再玩一次」會換新的一局；上一局的第 6 關成績還沒存好就先存，失敗時提示，不直接丟掉。
replayBtn.addEventListener("click", async () => {
  replayBtn.disabled = true;
  try {
    if (state.endReason === "complete") {
      await window.saveBeforeLeave(() => saveCurrentRun(STAGE_COUNT), { giveUpText: "不存了，再玩一次", queuedText: "之後補送，再玩一次", rejectedText: "先不管，再玩一次" });
    }
  } finally {
    replayBtn.disabled = false;
  }
  startGame();
});

// 結果畫面的「返回」：第 6 關成績還在送就等它送完，上次送失敗就再送一次，
// 否則一離開頁面請求會被取消，選單進度停在 50%。送失敗或 10 秒沒回應會提示，可再試一次。
backBtn.addEventListener("click", async () => {
  backBtn.disabled = true;
  try {
    await window.saveBeforeLeave(() => saveCurrentRun(STAGE_COUNT));
  } finally {
    window.leaveTo("../Select/index.html");
    backBtn.disabled = false;
  }
});
leaveBtn.addEventListener("click", leaveGame);
nextStageBtn.addEventListener("click", continueNextStage);

lobbyBtn.addEventListener("click", async () => {
  nextStageBtn.disabled = true;
  lobbyBtn.disabled = true;
  try {
    await window.saveBeforeLeave(() => saveCurrentRun(MID_STAGE));
    returnToLobby();
  } finally {
    // 中場回大廳是明確選擇，不再確認。萬一導向沒有發生，恢復按鈕避免卡在中場畫面；已存過不會重送
    nextStageBtn.disabled = false;
    lobbyBtn.disabled = false;
  }
});

document.addEventListener("keydown", (event) => {
  // 遊戲時鐘暫停時（例如確定離開、存檔中）不作答
  if (event.repeat || !state.playing || state.paused || state.busy || window.WebGameRuntime.paused) return;

  // 用 event.code 判斷實體按鍵：開著注音等輸入法時，按 A 的 event.key 不是 "a"（例如「ㄇ」），用 key 會收不到。
  if (event.code === "ArrowLeft" || event.code === "KeyA") {
    event.preventDefault();
    chooseDirection("left");
  } else if (event.code === "ArrowRight" || event.code === "KeyD") {
    event.preventDefault();
    chooseDirection("right");
  }
});

async function init() {
  promptEl.textContent = "圖片載入中…";
  const scenesReady = preloadSceneImages();
  // 同一個課次已完成前半就從第 4 關開始；查詢最多等 5 秒，與載入圖片同時進行。
  const startStagePromise = window.WebGameSecondHalf.startStage("TGame", { mode: "single", slots: [1] });
  const ok = await loadCsvFromUrl(CSV_URL);
  if (!ok) showToast("讀取不到 主題資料.csv，改用預設題目", true);
  // 先安排六關，再等待場景、角色與起始關物品圖片解碼完成。最多等待 8 秒後開始遊戲。
  const rules = buildStageRules();
  stageRules = rules;
  const firstLevel = await startStagePromise;
  await Promise.race([
    Promise.all([scenesReady, preloadLevelItems(firstLevel)]),
    wait(PRELOAD_TIMEOUT_MS),
  ]);
  startGame(rules, firstLevel);
}

function startGame(rules = buildStageRules(), firstLevel = 1) {
  clearInterval(state.timerId);
  state.score = 0;
  state.wrong = 0;
  state.answers = [];
  state.reactionSamples = [];
  state.startedAt = window.WebGameRuntime.now();
  state.endReason = "";
  savedStage = 0;
  savePromise = Promise.resolve();
  stageSnapshots = {};
  playId = window.WebGameApi.newSubmissionId();
  stageRules = rules;
  state.firstLevel = firstLevel;
  nextStageBtn.disabled = false;
  lobbyBtn.disabled = false;
  startLevel(firstLevel);
}

function startLevel(level) {
  clearInterval(state.timerId);
  state.roundToken += 1;
  state.level = level;
  state.levelDeadline = window.WebGameRuntime.now() + TIME_LIMIT_SEC * 1000;
  state.questionSeq = 0;
  state.remaining = TIME_LIMIT_SEC;
  state.busy = false;
  state.pendingCorrect = false;
  state.playing = true;
  state.paused = false;
  viewportGuard.hide();
  state.pausedReactionMs = 0;
  state.currentQuestion = makeQuestion(level, 0);
  preloadLevelItems(level);
  if (level < STAGE_COUNT) preloadLevelItems(level + 1);
  resultEl.classList.add("is-hidden");
  stageClearModal.classList.add("is-hidden");
  promptEl.classList.remove("is-hidden");
  resetSceneAndPlayer();
  itemLeft.classList.remove("is-fading");
  itemRight.classList.remove("is-fading");
  hideFeedback();
  renderQuestion();
  state.questionShownAt = window.WebGameRuntime.now();
  renderHud();
  state.timerId = setInterval(tick, 1000);
  viewportGuard.update();
}

function tick() {
  if (!state.playing || state.paused) return;
  state.remaining = Math.max(0, Math.ceil((state.levelDeadline - window.WebGameRuntime.now()) / 1000));
  renderHud();
  if (state.remaining <= 0) {
    endLevel();
  }
}

function currentQuestion() {
  return state.currentQuestion;
}

function makeQuestion(level, seq) {
  // const rule = STAGE_RULES[level - 1];
  const rule = stageRules[level - 1];
  const wrongItems =  rule.wrong || ALL_ITEMS.filter((item) => !rule.correct.includes(item));
  const correctItem = pick(rule.correct);
  const wrongItem = pick(wrongItems);
  const correctSide = Math.random() < 0.5 ? "left" : "right";
  return {
    id: `s${level}-${seq}`,
    prompt: rule.prompt,
    leftItem: correctSide === "left" ? correctItem : wrongItem,
    rightItem: correctSide === "right" ? correctItem : wrongItem,
    correct: correctSide,
  };
}

async function renderQuestion() {
  const question = currentQuestion();
  if (!question) return false;
  const token = state.roundToken;
  const isCurrent = () => token === state.roundToken && state.currentQuestion === question;
  state.ready = false;
  itemLeft.classList.add("is-fading");
  itemRight.classList.add("is-fading");
  setItemImage(itemLeft, question.leftItem);
  setItemImage(itemRight, question.rightItem);
  promptEl.textContent = question.prompt;
  if (!await window.TGameSupport.prepareItems([itemLeft, itemRight], ITEM_SWAP_MAX_WAIT_MS, isCurrent, labelCard)) return false;
  state.ready = true;
  state.questionShownAt = window.WebGameRuntime.now();
  itemLeft.classList.remove("is-fading");
  itemRight.classList.remove("is-fading");
  return true;
}

function renderHud() {
  scoreBox.textContent = `${state.score} 分`;
  timerBox.textContent = `${Math.max(0, state.remaining)} 秒`;
  levelBox.textContent = `${state.level} / ${STAGE_COUNT}`;
}

async function chooseDirection(choice) {
  if (!state.playing || state.paused || state.busy || !state.ready) return;
  if (window.WebGameRuntime.now() >= state.levelDeadline) {
    tick();
    return;
  }
  const token = state.roundToken;
  const question = currentQuestion();
  if (!question) return;

  state.busy = true;
  state.reactionSamples.push(Math.max(0, window.WebGameRuntime.now() - state.questionShownAt));
  const isCorrect = choice === question.correct;
  state.pendingCorrect = isCorrect;
  if (isCorrect) state.score += 1;
  else state.wrong += 1;

  state.answers.push({
    questionId: question.id,
    choice,
    correct: isCorrect,
    level: state.level,
  });

  player.classList.remove("is-arrive", "is-snap");
  scene.classList.remove("is-arrive", "is-snap", "is-turning");
  void player.offsetWidth;
  player.classList.add(choice === "left" ? "is-walk-left" : "is-walk-right");
  player.classList.add("is-walk-forward");
  scene.classList.add("is-near");
  setSceneBg("near");
  startWalkCycle(PLAYER_WALK_BACK);
  showFeedback(isCorrect);
  renderHud();

  await wait(NEAR_MS);
  if (!sameRound(token)) return;

  if (!isCorrect) {
    hideFeedback();
    resetSceneAndPlayer();
    state.questionShownAt = window.WebGameRuntime.now();
    state.busy = false;
    return;
  }

  player.classList.remove("is-walk-forward");
  startWalkCycle(PLAYER_WALK_TURN[choice], TURN_WALK_FRAME_MS);
  scene.classList.add("is-turning");
  setSceneBg(SCENE_TURN[choice]);
  await wait(TURN_MS);

  if (!sameRound(token)) return;

  state.pendingCorrect = false;
  state.questionSeq += 1;
  state.currentQuestion = makeQuestion(state.level, state.questionSeq);
  itemLeft.classList.add("is-fading");
  itemRight.classList.add("is-fading");
  const questionReady = renderQuestion();
  hideFeedback();
  resetSceneAndPlayer(true);
  // 新物品圖片解碼完成後才淡入，避免顯示舊圖片或延遲顯示。最多等待 300 ms。
  await Promise.all([
    wait(40),
    questionReady,
  ]);
  if (!sameRound(token)) return;
  state.questionShownAt = window.WebGameRuntime.now();
  player.classList.remove("is-snap");
  scene.classList.remove("is-snap");
  player.classList.add("is-arrive");
  scene.classList.add("is-arrive");
  itemLeft.classList.remove("is-fading");
  itemRight.classList.remove("is-fading");
  await wait(ARRIVE_MS);
  if (!sameRound(token)) return;
  state.busy = false;
}

function sameRound(token) {
  return token === state.roundToken && state.playing && !state.paused;
}

function pausePlay() {
  state.roundToken += 1;
  state.playing = false;
  state.paused = false;
  viewportGuard.hide();
  clearInterval(state.timerId);
  hideFeedback();
  resetSceneAndPlayer();
  itemLeft.classList.remove("is-fading");
  itemRight.classList.remove("is-fading");
  promptEl.classList.add("is-hidden");
}

function endLevel() {
  if (!state.playing) return;
  const finishedLevel = state.level;
  pausePlay();

  if (finishedLevel === MID_STAGE) {
    // 到中場就先送第 3 關，之後直接關掉頁面也保得住前三關。
    recordStageSnapshot(MID_STAGE);
    void saveCurrentRun(MID_STAGE);
    showLocalStageClear(true);
    return;
  }
  if (finishedLevel < STAGE_COUNT) {
    const token = state.roundToken;
    window.showStageClear(finishedLevel).then(() => {
      if (token === state.roundToken && !state.playing) startLevel(finishedLevel + 1);
    });
    return;
  }
  finishGame("complete");
}

function showLocalStageClear(isMidBreak) {
  stageClearTitle.textContent = isMidBreak ? "中場休息" : `第 ${state.level} 關結束`;
  stageClearText.innerHTML = isMidBreak
    ? "已完成一半的遊玩進度<br>要繼續遊玩嗎？"
    : "準備開始下一關嘍！";
  nextStageBtn.textContent = isMidBreak ? "繼續遊玩" : "繼續";
  lobbyBtn.classList.toggle("is-hidden", !isMidBreak);
  stageClearModal.classList.remove("is-hidden");
}

function continueNextStage() {
  startLevel(state.level + 1);
}

function returnToLobby() {
  window.leaveTo("../Select/index.html");
}

// 已開始、還沒打完六關就關掉頁面時，先跳瀏覽器的離開詢問。
window.guardUnload(() => state.startedAt !== 0 && state.endReason === "");

function finishGame(reason) {
  pausePlay();
  state.endReason = reason;
  stageClearModal.classList.add("is-hidden");
  const total = state.score + state.wrong;
  resultTitle.textContent = "挑戰完成！";
  resultScore.textContent = `${state.score} / ${Math.max(total, 1)} 分`;
  resultHint.textContent = "六關都結束了，看看這次的得分";
  resultEl.classList.remove("is-hidden");
  window.WebGameAudio?.playComplete();
  recordStageSnapshot(STAGE_COUNT);
  void saveCurrentRun(STAGE_COUNT);
}

// 已送出（或正在送）的最高關卡與那次送出；同一關或更低的關卡不再另送。
let savedStage = 0;
let savePromise = Promise.resolve();
// 這一局的 submissionId：中場先送的第 3 關與打完的第 6 關共用，後端用較高關卡更新同一列。
let playId = "";

function takeSnapshot() {
  return {
    score: state.score,
    wrong: state.wrong,
    answers: state.answers.slice(),
    reactionSamples: state.reactionSamples.slice(),
    endedAt: window.WebGameRuntime.now(),
  };
}

function completedStage() {
  const midOpen = !stageClearModal.classList.contains("is-hidden");
  const shared = document.querySelector(".shared-stage-clear");
  const sharedOpen = shared && !shared.hidden;
  if (state.endReason === "complete") return STAGE_COUNT;
  if (midOpen || sharedOpen) return state.level;
  return Math.max(0, state.level - 1);
}

// 先確認再存檔：取消時什麼都不送，避免檢查點和之後打完的成績各留一筆。
// 確定後遊戲維持暫停（計時凍結、按鍵不作答）直到導頁，存檔慢也不會打完下一關多送一筆。
// 這段只等 fetch，不等遊戲的計時器；萬一出錯沒導頁就解除暫停，讓遊戲繼續。
async function leaveGame() {
  leaveBtn.disabled = true;
  try {
    if (!(await window.confirmLeave())) return;
    try {
      const completed = completedStage();
      // 後半那一局沒有前三關的成績，中途離開什麼都不送，下次進來仍從第 4 關開始
      const stage = completed >= STAGE_COUNT ? STAGE_COUNT : state.firstLevel === 1 && completed >= MID_STAGE ? MID_STAGE : 0;
      // 存檔失敗或後端 10 秒沒回應會提示，可再試一次；不會默默丟掉成績。
      if (stage) await window.saveBeforeLeave(() => saveCurrentRun(stage));
      window.leaveTo('../Select/index.html');
    } catch (err) {
      console.error("離開失敗：", err);
      window.cancelLeave();
    }
  } finally {
    leaveBtn.disabled = false;
  }
}

function saveCurrentRun(stage) {
  if (stage <= savedStage) return savePromise;
  savedStage = stage;
  savePromise = sendStageResult(stage).then((ok) => {
    // 送失敗時清掉紀錄，下次離開會再送；同一個 submissionId 重送不會多一列。
    if (!ok && savedStage === stage) savedStage = 0;
    return ok;
  });
  return savePromise;
}

// 有該關結束快照就用快照；沒有（照理不會發生）才用現在的成績。
// endTime 是牆上時間：快照的結束當下，endTime − startTime 才會等於 duration。
function sendStageResult(stage) {
  const snapshot = stageSnapshots[stage] || takeSnapshot();
  const total = Math.max(snapshot.score + snapshot.wrong, 1);
  return submitResult({
    score: snapshot.score,
    wrong: snapshot.wrong,
    // 0–1 的原始比例，與雙人版及其他遊戲一致，不先四捨五入。
    accuracy: snapshot.score / total,
    duration: snapshot.endedAt - state.startedAt,
    stage,
    levelAccuracy: levelAccuracyText(snapshot.answers, stage),
    avgReactionMs: average(snapshot.reactionSamples),
    questionCount: snapshot.answers.length,
    endTime: window.WebGameRuntime.toWallTime(snapshot.endedAt),
  });
}

/** 沒有任何作答記錄時回傳 null（而不是 0），讓老師後台顯示「—」而非「0.0秒」。 */
function average(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function levelAccuracyText(answers, stageCount) {
  const values = [];
  for (let level = state.firstLevel; level <= stageCount; level += 1) {
    const mine = answers.filter((answer) => answer.level === level);
    const ratio = mine.length
      ? mine.filter((answer) => answer.correct).length / mine.length
      : 0;
    values.push(Number(ratio.toFixed(4)));
  }
  return values.join(",");
}

function showFeedback(isCorrect) {
  window.WebGameAudio?.[isCorrect ? "playCorrect" : "playWrong"]();
  feedbackEl.textContent = isCorrect ? "答對了！" : "答錯了";
  feedbackEl.classList.toggle("is-correct", isCorrect);
  feedbackEl.classList.toggle("is-wrong", !isCorrect);
  feedbackEl.classList.add("is-show");
}

function hideFeedback() {
  feedbackEl.classList.remove("is-show", "is-correct", "is-wrong");
  feedbackEl.textContent = "";
}

function resetSceneAndPlayer(keepHidden) {
  stopWalkCycle();
  player.classList.remove("is-walk-left", "is-walk-right", "is-walk-forward", "is-arrive");
  scene.classList.remove("is-arrive", "is-near", "is-turning");
  player.classList.toggle("is-snap", Boolean(keepHidden));
  scene.classList.toggle("is-snap", Boolean(keepHidden));
  setSceneBg("back");
  setPlayerSprite(PLAYER_BACK);
  if (!keepHidden) {
    player.classList.remove("is-snap");
    scene.classList.remove("is-snap");
  }
}

function startWalkCycle(frames, frameMs) {
  stopWalkCycle();
  const list = frames && frames.length ? frames : PLAYER_WALK_BACK;
  const delay = frameMs || WALK_FRAME_MS;
  state.walkFrame = 0;
  setPlayerSprite(list[0]);
  state.walkTimer = setInterval(() => {
    state.walkFrame = (state.walkFrame + 1) % list.length;
    setPlayerSprite(list[state.walkFrame]);
  }, delay);
}

function stopWalkCycle() {
  if (state.walkTimer) {
    clearInterval(state.walkTimer);
    state.walkTimer = null;
  }
}

function setSceneBg(name) {
  bgLayers.forEach((layer) => {
    const id = layer.dataset.bg;
    if (id === "back") {
      layer.classList.add("is-show");
      return;
    }
    const keepNearUnderTurn =
      (name === "turn-left" || name === "turn-right") && id === "near";
    layer.classList.toggle("is-show", id === name || keepNearUnderTurn);
  });
}

function setPlayerSprite(src) {
  if (playerImg.getAttribute("src") === src) return;
  playerImg.src = src;
}

function preloadSceneImages() {
  const sources = [
    "img/TGameBack.png",
    "img/TGameNear.png",
    "img/TGameTurnLeft.png",
    "img/TGameTurnRight.png",
    PLAYER_BACK,
    PLAYER_TURN.left,
    PLAYER_TURN.right,
    ...PLAYER_WALK_BACK,
    ...PLAYER_WALK_TURN.left,
    ...PLAYER_WALK_TURN.right,
  ];
  return Promise.all(sources.map(preloadImage));
}

function showPlayerPlaceholder() {
  playerImg.classList.add("is-hidden");
  playerPlaceholder.classList.remove("is-hidden");
}

function hidePlayerPlaceholder() {
  playerPlaceholder.classList.add("is-hidden");
  playerImg.classList.remove("is-hidden");
}
// =============================================================================
// CSV 匯入題目
// 欄位：主題, 主題描述, 類型, 項目1 ~ 項目N（可再加一欄「年級」）
// 「類型」填 正確 / 錯誤；同一個主題可以分成多列。
// 項目名稱若有對應的 img/items/名稱.png 就顯示圖片，沒有就自動產生文字卡。
// =============================================================================

async function loadCsvFromUrl(url) {
  try {
    const res = await fetch(encodeURI(url), { cache: "no-store" });
    if (!res.ok) return false;
    const buffer = await res.arrayBuffer();
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      text = new TextDecoder("big5").decode(buffer);
    }
    const { themes, warnings } = buildThemesFromRows(parseCSV(text));
    if (warnings.length) console.warn("CSV 提醒：\n" + warnings.join("\n"));
    customThemes = themes;
    return true;
  } catch (err) {
    console.warn("讀取 CSV 失敗，改用預設或先前匯入的題目：", err);
    return false;
  }
}

async function submitResult(data) {
  const { grade, caseId, school, currentDay } = window.WebGameAuth.players()[0];

  const payload = {
    lessonId: "1140908_TGame",
    data: {
      grade,
      caseId,
      school,
      currentDay,
      startTime: window.WebGameRuntime.toWallTime(state.startedAt),
      // 該關結束當下，endTime − startTime 才會等於 TGame_duration。
      endTime: data.endTime ?? Date.now(),
      mode: "single",
      submissionId: playId,
      stats: [
        { apiname: "TGame_correct", value: data.score },
        { apiname: "TGame_wrong", value: data.wrong },
        { apiname: "TGame_accuracy", value: data.accuracy },
        { apiname: "TGame_duration", value: data.duration },
        { apiname: "TGame_stage", value: data.stage },
        { apiname: "TGame_levelAccuracy", value: data.levelAccuracy },
        { apiname: "TGame_avgReactionMs", value: data.avgReactionMs },
        { apiname: "TGame_questionCount", value: data.questionCount },
      ],
    },
  };

  try {
    const res = await window.WebGameOutbox.submit(payload, { timeoutMs: window.WebGameApi.SAVE_TIMEOUT_MS });
    if (res.status !== 201) {
      const errData = await res.json().catch(() => ({}));
      console.error(`成績送出失敗 ${res.status}:`, errData.detail || "寫入失敗");
      return false;
    }
    return true;
  } catch (err) {
    console.error("成績送出失敗：", err);
    return false;
  }
}

function pauseForViewport() {
  if (!state.playing) return false;
  if (state.paused) {
    // 畫面再次縮小時，取消尚未完成的恢復流程。只檢查解碼完成時的尺寸無法處理此情況。
    state.roundToken += 1;
    return true;
  }
  if (window.WebGameRuntime.now() >= state.levelDeadline) { tick();return false; }
  state.pausedRemainingMs = state.levelDeadline - window.WebGameRuntime.now();
  const lastAnswer = state.answers[state.answers.length - 1];
  state.pausedReactionMs = state.ready && (!state.busy || lastAnswer?.questionId !== state.currentQuestion.id)
    ? Math.max(0, window.WebGameRuntime.now() - state.questionShownAt) : 0;
  state.remaining = Math.ceil(state.pausedRemainingMs / 1000);
  state.paused = true;
  state.roundToken += 1;
  clearInterval(state.timerId);
  if (state.pendingCorrect) {
    state.questionSeq += 1;
    state.currentQuestion = makeQuestion(state.level, state.questionSeq);
  }
  state.pendingCorrect = false;
  state.busy = false;
  resetSceneAndPlayer();
  hideFeedback();
  void renderQuestion();
  renderHud();
  return true;
}

async function resumeViewport() {
  if (!state.playing || !state.paused || !viewportGuard.isUsable()) return false;
  const token = ++state.roundToken;
  const ready = await renderQuestion();
  if (!ready || token !== state.roundToken || !viewportGuard.isUsable()) return false;
  state.paused = false;
  state.levelDeadline = window.WebGameRuntime.now() + state.pausedRemainingMs;
  state.questionShownAt = window.WebGameRuntime.now() - state.pausedReactionMs;
  state.timerId = setInterval(tick, 1000);
  renderHud();
  return true;
}

const viewportGuard = window.TGameSupport.createViewportGuard({
  minWidth: 600, minHeight: 450,
  onBlock: pauseForViewport, onResume: resumeViewport, onLeave: leaveGame,
});

// 所有 const／function 宣告完成後才啟動，避免 TDZ 錯誤。
init();
