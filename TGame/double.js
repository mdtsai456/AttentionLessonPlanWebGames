// =============================================================================
// TGame/double.js / 勇闖迷宮（雙人）
// 左右各有獨立的 T 型迷宮與角色。P1 使用 A／D，P2 使用左右鍵。
// 每關共用 60 秒倒數，和單人一樣一進關就開始計時（#188）。
// 時間結束後，兩側同時進入下一關。關卡時間內各自連續作答，無須互相等待。
// =============================================================================

const TIME_LIMIT_MS = TIME_LIMIT_SEC * 1000;
const HUD_TICK_MS = 200;

const PLAYER_BASE = {
  p1: "img/player1",
  p2: "img/player2",
};

const resultEl = document.getElementById("result");
const resultTitle = document.getElementById("result-title");
const resultScoreP1 = document.getElementById("result-score-p1");
const resultScoreP2 = document.getElementById("result-score-p2");
const resultHint = document.getElementById("result-hint");
const replayBtn = document.getElementById("replay-btn");
const backBtn = document.getElementById("back-btn");

const midBreakEl = document.getElementById("mid-break");

const session = {
  level: 1,
  // 這一局的起始關：1，或兩位都已完成前半時的 4（後半那一局）
  firstLevel: 1,
  roundToken: 0,
  levelDeadline: 0,
  playing: false,
  paused: false,
  pausedRemainingMs: TIME_LIMIT_MS,
  startedAt: 0,
  timerId: null,
  endReason: "",
  // 同一局兩位玩家共用 pairId，後端用來配對兩筆成績。每次開新局時更換。
  pairId: "",
  // 這一局的 submissionId，每次開新局時更換。
  playId: "",
};

const players = {
  p1: createPlayer("p1"),
  p2: createPlayer("p2"),
};

// 「再玩一次」會換新的一局；上一局兩人的第 6 關成績還沒存好就先存，失敗時提示，不直接丟掉。
replayBtn.addEventListener("click", async () => {
  replayBtn.disabled = true;
  try {
    if (session.endReason === "complete") {
      await window.saveBeforeLeave(() => saveBoth(STAGE_COUNT), { giveUpText: "不存了，再玩一次", queuedText: "之後補送，再玩一次", rejectedText: "先不管，再玩一次" });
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
    await window.saveBeforeLeave(() => saveBoth(STAGE_COUNT));
  } finally {
    window.leaveTo("../Select/index.html");
    backBtn.disabled = false;
  }
});

// 已開始、還沒打完六關就關掉頁面時，先跳瀏覽器的離開詢問。
window.guardUnload(() => session.startedAt !== 0 && session.endReason === "");

document.getElementById("mid-continue").addEventListener("click", () => {
  startLevel(session.level + 1);
});
document.getElementById("leave-btn").addEventListener("click", leaveGame);
// 設定重新載入題目的按鈕事件。

// 已送出（或正在送）的最高關卡與那次送出；同一關或更低的關卡不再另送。
let savedStage = 0;
let savePromise = Promise.resolve();

function takeSnapshot() {
  const copy = (player) => ({
    score: player.score,
    answers: player.answers.slice(),
    reactionSamples: player.reactionSamples.slice(),
  });
  return { p1: copy(players.p1), p2: copy(players.p2), endedAt: window.WebGameRuntime.now() };
}

function completedStage() {
  const midOpen = !midBreakEl.classList.contains("is-hidden");
  const shared = document.querySelector(".shared-stage-clear");
  const sharedOpen = shared && !shared.hidden;
  if (session.endReason === "complete") return STAGE_COUNT;
  if (midOpen || sharedOpen) return session.level;
  return Math.max(0, session.level - 1);
}

// 先確認再存檔：取消時什麼都不送，避免檢查點和之後打完的成績各留一筆。
// 確定後遊戲維持暫停（計時凍結、按鍵不作答）直到導頁，存檔慢也不會打完下一關多送一筆。
// 這段只等 fetch，不等遊戲的計時器；萬一出錯沒導頁就解除暫停，讓遊戲繼續。
async function leaveGame() {
  const leaveBtn = document.getElementById("leave-btn");
  leaveBtn.disabled = true;
  try {
    if (!(await window.confirmLeave())) return;
    try {
      const completed = completedStage();
      // 後半那一局沒有前三關的成績，中途離開什麼都不送，下次進來仍從第 4 關開始
      const stage = completed >= STAGE_COUNT ? STAGE_COUNT : session.firstLevel === 1 && completed >= MID_STAGE ? MID_STAGE : 0;
      // 存檔失敗或後端 10 秒沒回應會提示，可再試一次；不會默默丟掉成績。
      if (stage) await window.saveBeforeLeave(() => saveBoth(stage));
      window.leaveTo("../Select/index.html");
    } catch (err) {
      console.error("離開失敗：", err);
      window.cancelLeave();
    }
  } finally {
    leaveBtn.disabled = false;
  }
}

function saveBoth(stage) {
  if (!stage || stage <= savedStage) return savePromise;
  savedStage = stage;
  savePromise = Promise.all([players.p1, players.p2].map((player, index) => savePlayer(player, index, stage)))
    .then((results) => {
      // 有人送失敗時清掉紀錄，下次離開會再送兩人；同一個 submissionId 重送不會多一列。
      const ok = results.every(Boolean);
      if (!ok && savedStage === stage) savedStage = 0;
      return ok;
    });
  return savePromise;
}

function levelAccuracyText(answers, stageCount) {
  const values = [];
  for (let level = session.firstLevel; level <= stageCount; level += 1) {
    const mine = answers.filter((answer) => answer.level === level);
    const ratio = mine.length
      ? mine.filter((answer) => answer.correct).length / mine.length
      : 0;
    values.push(Number(ratio.toFixed(4)));
  }
  return values.join(",");
}

async function savePlayer(player, index, stage) {
  const { grade, caseId, school, currentDay } = window.WebGameAuth.players()[index];
  // 有該關結束快照就用快照；沒有（照理不會發生）才用現在的成績。
  const snapshot = stageSnapshots[stage] || takeSnapshot();
  const mine = snapshot[player.id];
  const startedAt = session.startedAt || snapshot.endedAt;
  const answered = Math.max(mine.answers.length, 1);
  const wrong = Math.max(mine.answers.length - mine.score, 0);
  return window.WebGameOutbox.submit({
      lessonId: "1140908_TGame",
      data: {
        grade,
        caseId,
        school,
        currentDay,
        startTime: window.WebGameRuntime.toWallTime(startedAt),
        // 快照的結束當下，endTime − startTime 才會等於 duration。
        endTime: window.WebGameRuntime.toWallTime(snapshot.endedAt),
        mode: "double",
        pairId: session.pairId,
        // 中場先送的第 3 關與打完的第 6 關共用，後端用較高關卡更新同一列。
        // 後端以「學生身分 + submissionId」區分，兩位玩家共用同一個值也不會撞在一起。
        submissionId: session.playId,
        stats: [
          { apiname: "TGame_correct", value: mine.score },
          { apiname: "TGame_wrong", value: wrong },
          { apiname: "TGame_accuracy", value: mine.score / answered },
          { apiname: "TGame_duration", value: snapshot.endedAt - startedAt },
          { apiname: "TGame_stage", value: stage },
          { apiname: "TGame_levelAccuracy", value: levelAccuracyText(mine.answers, stage) },
          {
            // 沒有任何作答記錄時送 null（而不是 0），讓老師後台顯示「—」而非「0.0秒」。
            apiname: "TGame_avgReactionMs",
            value: mine.reactionSamples.length
              ? mine.reactionSamples.reduce((sum, value) => sum + value, 0) / mine.reactionSamples.length
              : null,
          },
          { apiname: "TGame_questionCount", value: mine.answers.length },
        ],
      },
  }, { player: index + 1, timeoutMs: window.WebGameApi.SAVE_TIMEOUT_MS }).then((response) => response.status === 201).catch((error) => {
    console.error(error);
    return false;
  });
}

document.getElementById("mid-lobby").addEventListener("click", async () => {
  document.getElementById("mid-continue").disabled = true;
  document.getElementById("mid-lobby").disabled = true;
  try {
    await window.saveBeforeLeave(() => saveBoth(MID_STAGE));
    window.leaveTo("../Select/index.html");
  } finally {
    // 中場回大廳是明確選擇，不再確認。萬一導向沒有發生，恢復按鈕避免卡在中場畫面；已存過不會重送
    document.getElementById("mid-continue").disabled = false;
    document.getElementById("mid-lobby").disabled = false;
  }
});

document.addEventListener("keydown", (event) => {
  // 遊戲時鐘暫停時（例如確定離開、存檔中）不作答
  if (event.repeat || !session.playing || session.paused || window.WebGameRuntime.paused) return;

  // 用 event.code 判斷實體按鍵：開著注音等輸入法時，按 A 的 event.key 不是 "a"（例如「ㄇ」），用 key 會收不到。
  if (event.code === "KeyA") {
    event.preventDefault();
    chooseDirection(players.p1, "left");
  } else if (event.code === "KeyD") {
    event.preventDefault();
    chooseDirection(players.p1, "right");
  } else if (event.code === "ArrowLeft") {
    event.preventDefault();
    chooseDirection(players.p2, "left");
  } else if (event.code === "ArrowRight") {
    event.preventDefault();
    chooseDirection(players.p2, "right");
  }
});

async function init() {
  [players.p1, players.p2].forEach((player) => {
    player.promptEl.textContent = "圖片載入中…";
  });
  const scenesReady = preloadSceneImages();
  // 兩位玩家都只完成前半才從第 4 關開始；查詢最多等 5 秒，與載入圖片同時進行。
  const startStagePromise = window.WebGameSecondHalf.startStage("TGame", { mode: "double", slots: [1, 2] });
  const result = await loadCsvFromUrl(CSV_URL); // 自動讀取 CSV。失敗時使用預設題目。
  if (!result.ok) showToast("讀取不到 主題資料.csv，改用預設題目", true);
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

function createPlayer(id) {
  const root = document.querySelector(`[data-player="${id}"]`);
  const playerImg = root.querySelector(".player-img");
  const playerPlaceholder = root.querySelector(".player-placeholder");
  const player = {
    id,
    label: id === "p1" ? "玩家一" : "玩家二",
    root,
    scene: root.querySelector(".scene"),
    bgLayers: root.querySelectorAll(".bg"),
    playerEl: root.querySelector(".player"),
    playerImg,
    playerPlaceholder,
    itemLeft: root.querySelector(".item-left"),
    itemRight: root.querySelector(".item-right"),
    scoreBox: root.querySelector(".score-box"),
    roundEl: root.querySelector(".round"),
    progressEl: root.querySelector(".progress-track"),
    progressFill: root.querySelector(".progress-fill"),
    promptEl: root.querySelector(".prompt"),
    feedbackEl: root.querySelector(".feedback"),
    assets: makePlayerAssets(PLAYER_BASE[id]),
    questionSeq: 0,
    currentQuestion: null,
    reactionSamples: [],
    questionShownAt: 0,
    pausedReactionMs: 0,
    score: 0,
    busy: false,
    ready: false,
    pendingCorrect: false,
    answers: [],
    walkTimer: null,
    walkFrame: 0,
  };

  playerImg.addEventListener("error", () => showPlayerPlaceholder(player));
  playerImg.addEventListener("load", () => hidePlayerPlaceholder(player));
  return player;
}

function makePlayerAssets(base) {
  return {
    back: `${base}/playerBack.png`,
    turn: {
      left: `${base}/playerTurnLeft.png`,
      right: `${base}/playerTurnRight.png`,
    },
    walkBack: Array.from(
      { length: 12 },
      (_, index) =>
        `${base}/walk/playerBackWalk${String(index + 1).padStart(2, "0")}.png`
    ),
    walkTurn: {
      left: Array.from(
        { length: 5 },
        (_, index) =>
          `${base}/walkLeft/playerTurnLeftWalk${String(index + 1).padStart(2, "0")}.png`
      ),
      right: Array.from(
        { length: 5 },
        (_, index) =>
          `${base}/walkRight/playerTurnRightWalk${String(index + 1).padStart(2, "0")}.png`
      ),
    },
  };
}

function startGame(rules = buildStageRules(), firstLevel = 1) {
  clearInterval(session.timerId);
  savedStage = 0;
  savePromise = Promise.resolve();
  stageSnapshots = {};
  session.pairId = window.WebGameApi.uuid();
  session.playId = window.WebGameApi.newSubmissionId();
  session.startedAt = window.WebGameRuntime.now();
  session.endReason = "";
  stageRules = rules;
  session.firstLevel = firstLevel;
  resultEl.classList.add("is-hidden");
  midBreakEl.classList.add("is-hidden");
  document.getElementById("mid-continue").disabled = false;
  document.getElementById("mid-lobby").disabled = false;

  [players.p1, players.p2].forEach((player) => {
    player.score = 0;
    player.answers = [];
    player.reactionSamples = [];
    player.promptEl.classList.remove("is-hidden");
  });

  startLevel(firstLevel);
}

function startLevel(level) {
  clearInterval(session.timerId);
  session.roundToken += 1;
  session.level = level;
  // 和單人一樣一進關就開始倒數：以截止時間戳計算剩餘秒數，避免每秒遞減造成計時誤差。
  session.levelDeadline = window.WebGameRuntime.now() + TIME_LIMIT_MS;
  session.playing = true;
  session.paused = false;
  viewportGuard.hide();
  resultEl.classList.add("is-hidden");
  midBreakEl.classList.add("is-hidden");
  preloadLevelItems(level);
  if (level < STAGE_COUNT) preloadLevelItems(level + 1);

  [players.p1, players.p2].forEach((player) => {
    player.busy = false;
    player.pendingCorrect = false;
    player.questionSeq = 0;
    player.currentQuestion = makeQuestion(level, 0);
    player.promptEl.classList.remove("is-hidden");
    player.itemLeft.classList.remove("is-fading");
    player.itemRight.classList.remove("is-fading");
    resetSceneAndPlayer(player);
    hideFeedback(player);
    renderQuestion(player);
    player.questionShownAt = window.WebGameRuntime.now();
    renderPlayerHud(player);
  });

  session.timerId = setInterval(tick, HUD_TICK_MS);
  viewportGuard.update();
}

function tick() {
  if (!session.playing || session.paused) return;
  renderAllHud();
  if (window.WebGameRuntime.now() >= session.levelDeadline) endLevel();
}

function endLevel() {
  if (!session.playing) return;
  const finishedLevel = session.level;
  session.playing = false;
  session.paused = false;
  viewportGuard.hide();
  session.roundToken += 1;
  clearInterval(session.timerId);
  settlePlayers();

  if (finishedLevel === MID_STAGE) {
    // 到中場就先送兩人的第 3 關，之後直接關掉頁面也保得住前三關。
    recordStageSnapshot(MID_STAGE);
    void saveBoth(MID_STAGE);
    document.getElementById("mid-continue").disabled = false;
    document.getElementById("mid-lobby").disabled = false;
    midBreakEl.classList.remove("is-hidden");
    return;
  }
  if (finishedLevel < STAGE_COUNT) {
    const token = session.roundToken;
    window.showStageClear(finishedLevel).then(() => {
      if (token === session.roundToken && !session.playing) startLevel(finishedLevel + 1);
    });
    return;
  }
  finishGame();
}

function makeQuestion(level, seq) {
  const rule = stageRules[level - 1];
  const wrongItems =
    rule.wrong || ALL_ITEMS.filter((item) => !rule.correct.includes(item));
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

function currentQuestion(player) {
  return player.currentQuestion;
}

async function renderQuestion(player) {
  const question = currentQuestion(player);
  if (!question) return false;
  const token = session.roundToken;
  const isCurrent = () => token === session.roundToken && player.currentQuestion === question;
  player.ready = false;
  player.itemLeft.classList.add("is-fading");
  player.itemRight.classList.add("is-fading");
  setItemImage(player.itemLeft, question.leftItem);
  setItemImage(player.itemRight, question.rightItem);
  player.promptEl.textContent = question.prompt;
  if (!await window.TGameSupport.prepareItems([player.itemLeft, player.itemRight], ITEM_SWAP_MAX_WAIT_MS, isCurrent, labelCard)) return false;
  player.ready = true;
  player.questionShownAt = window.WebGameRuntime.now();
  player.itemLeft.classList.remove("is-fading");
  player.itemRight.classList.remove("is-fading");
  return true;
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function renderAllHud() {
  renderPlayerHud(players.p1);
  renderPlayerHud(players.p2);
}

// 與 DAT_double 相同：「第 N 題・剩餘 S 秒（第 X / 6 關）」與直立進度條
function renderPlayerHud(player) {
  setText(player.scoreBox, `${player.score} 分`);
  const levelText = `（第 ${session.level} / ${STAGE_COUNT} 關）`;
  const leftMs = session.paused ? session.pausedRemainingMs : session.levelDeadline - window.WebGameRuntime.now();
  const left = Math.max(0, Math.ceil(leftMs / 1000));
  setText(player.roundEl, `第 ${player.questionSeq + 1} 題・剩餘 ${left} 秒${levelText}`);
  const used = Math.min(TIME_LIMIT_MS, TIME_LIMIT_MS - leftMs);
  const ratio = (session.level - 1 + used / TIME_LIMIT_MS) / STAGE_COUNT;
  player.progressEl.setAttribute("aria-valuenow", Math.round(ratio * 100));
  player.progressFill.style.height = `${Math.min(100, ratio * 100)}%`;
}

async function chooseDirection(player, choice) {
  if (!session.playing || session.paused || player.busy || !player.ready) return;
  if (window.WebGameRuntime.now() >= session.levelDeadline) {
    tick();
    return;
  }

  const question = currentQuestion(player);
  if (!question) return;

  const token = session.roundToken;
  player.busy = true;
  player.reactionSamples.push(Math.max(0, window.WebGameRuntime.now() - player.questionShownAt));
  const isCorrect = choice === question.correct;
  player.pendingCorrect = isCorrect;
  if (isCorrect) player.score += 1;

  player.answers.push({
    questionId: question.id,
    choice,
    correct: isCorrect,
    level: session.level,
  });

  player.playerEl.classList.remove("is-arrive", "is-snap");
  player.scene.classList.remove("is-arrive", "is-snap", "is-turning");
  void player.playerEl.offsetWidth;
  player.playerEl.classList.add(choice === "left" ? "is-walk-left" : "is-walk-right");
  player.playerEl.classList.add("is-walk-forward");
  player.scene.classList.add("is-near");
  setSceneBg(player, "near");
  startWalkCycle(player, player.assets.walkBack);
  showFeedback(player, isCorrect);
  renderPlayerHud(player);

  await wait(NEAR_MS);
  if (!sameRound(token)) return;

  if (!isCorrect) {
    hideFeedback(player);
    resetSceneAndPlayer(player);
    player.questionShownAt = window.WebGameRuntime.now();
    player.busy = false;
    return;
  }

  player.playerEl.classList.remove("is-walk-forward");
  startWalkCycle(player, player.assets.walkTurn[choice], TURN_WALK_FRAME_MS);
  player.scene.classList.add("is-turning");
  setSceneBg(player, SCENE_TURN[choice]);
  await wait(TURN_MS);

  if (!sameRound(token)) return;

  player.pendingCorrect = false;
  player.questionSeq += 1;
  player.currentQuestion = makeQuestion(session.level, player.questionSeq);
  player.itemLeft.classList.add("is-fading");
  player.itemRight.classList.add("is-fading");
  const questionReady = renderQuestion(player);
  hideFeedback(player);
  resetSceneAndPlayer(player, true);
  // 新物品圖片解碼完成後才淡入，避免顯示舊圖片或延遲顯示。最多等待 300 ms。
  await Promise.all([
    wait(40),
    questionReady,
  ]);
  if (!sameRound(token)) return;
  player.questionShownAt = window.WebGameRuntime.now();

  player.playerEl.classList.remove("is-snap");
  player.scene.classList.remove("is-snap");
  player.playerEl.classList.add("is-arrive");
  player.scene.classList.add("is-arrive");
  player.itemLeft.classList.remove("is-fading");
  player.itemRight.classList.remove("is-fading");
  await wait(ARRIVE_MS);
  if (!sameRound(token)) return;
  player.busy = false;
}

function sameRound(token) {
  return token === session.roundToken && session.playing && !session.paused;
}

function settlePlayers() {
  [players.p1, players.p2].forEach((player) => {
    player.busy = false;
    hideFeedback(player);
    resetSceneAndPlayer(player);
    player.itemLeft.classList.remove("is-fading");
    player.itemRight.classList.remove("is-fading");
  });
}

function finishGame() {
  if (session.endReason === "complete") return;
  session.playing = false;
  session.endReason = "complete";
  session.roundToken += 1;
  clearInterval(session.timerId);
  midBreakEl.classList.add("is-hidden");
  settlePlayers();
  [players.p1, players.p2].forEach((player) => {
    player.promptEl.classList.add("is-hidden");
  });

  resultTitle.textContent = "挑戰完成！";
  [players.p1, players.p2].forEach((player, index) => {
    const el = index === 0 ? resultScoreP1 : resultScoreP2;
    el.textContent = `${player.label}：${player.score} / ${Math.max(player.answers.length, 1)} 分`;
  });
  resultHint.textContent = "六關都結束了，看看這次的得分";
  resultEl.classList.remove("is-hidden");
  window.WebGameAudio?.playComplete();
  recordStageSnapshot(STAGE_COUNT);
  void saveBoth(STAGE_COUNT);
}

function showFeedback(player, isCorrect) {
  window.WebGameAudio?.[isCorrect ? "playCorrect" : "playWrong"]();
  player.feedbackEl.textContent = isCorrect ? "答對了！" : "答錯了";
  player.feedbackEl.classList.toggle("is-correct", isCorrect);
  player.feedbackEl.classList.toggle("is-wrong", !isCorrect);
  player.feedbackEl.classList.add("is-show");
}

function hideFeedback(player) {
  player.feedbackEl.classList.remove("is-show", "is-correct", "is-wrong");
  player.feedbackEl.textContent = "";
}

function resetSceneAndPlayer(player, keepHidden) {
  stopWalkCycle(player);
  player.playerEl.classList.remove(
    "is-walk-left",
    "is-walk-right",
    "is-walk-forward",
    "is-arrive"
  );
  player.scene.classList.remove("is-arrive", "is-near", "is-turning");
  player.playerEl.classList.toggle("is-snap", Boolean(keepHidden));
  player.scene.classList.toggle("is-snap", Boolean(keepHidden));
  setSceneBg(player, "back");
  setPlayerSprite(player, player.assets.back);
  if (!keepHidden) {
    player.playerEl.classList.remove("is-snap");
    player.scene.classList.remove("is-snap");
  }
}

function startWalkCycle(player, frames, frameMs) {
  stopWalkCycle(player);
  const list = frames && frames.length ? frames : player.assets.walkBack;
  const delay = frameMs || WALK_FRAME_MS;
  player.walkFrame = 0;
  setPlayerSprite(player, list[0]);
  player.walkTimer = setInterval(() => {
    player.walkFrame = (player.walkFrame + 1) % list.length;
    setPlayerSprite(player, list[player.walkFrame]);
  }, delay);
}

function stopWalkCycle(player) {
  if (player.walkTimer) {
    clearInterval(player.walkTimer);
    player.walkTimer = null;
  }
}

function setSceneBg(player, name) {
  player.bgLayers.forEach((layer) => {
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

function setPlayerSprite(player, src) {
  if (player.playerImg.getAttribute("src") === src) return;
  player.playerImg.src = src;
}

function preloadSceneImages() {
  const sources = [
    "img/TGameBack.png",
    "img/TGameNear.png",
    "img/TGameTurnLeft.png",
    "img/TGameTurnRight.png",
    ...[players.p1, players.p2].flatMap((player) => [
      player.assets.back,
      player.assets.turn.left,
      player.assets.turn.right,
      ...player.assets.walkBack,
      ...player.assets.walkTurn.left,
      ...player.assets.walkTurn.right,
    ]),
  ];

  return Promise.all(Array.from(new Set(sources)).map(preloadImage));
}

function showPlayerPlaceholder(player) {
  player.playerImg.classList.add("is-hidden");
  player.playerPlaceholder.classList.remove("is-hidden");
}

function hidePlayerPlaceholder(player) {
  player.playerPlaceholder.classList.add("is-hidden");
  player.playerImg.classList.remove("is-hidden");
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
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
    return { ok: true, count: themes.length, warnings: warnings.length };
  } catch (err) {
    console.warn("讀取 CSV 失敗，沿用目前的題目：", err);
    return { ok: false, error: err };
  }
}

function pauseForViewport() {
  if (!session.playing) return false;
  if (session.paused) {
    // 再次縮小時取消尚未完成的恢復，保留已保存的時間與題目。
    session.roundToken += 1;
    return true;
  }
  if (window.WebGameRuntime.now() >= session.levelDeadline) { tick();return false; }
  session.pausedRemainingMs = session.levelDeadline - window.WebGameRuntime.now();
  [players.p1, players.p2].forEach((player) => {
    const lastAnswer = player.answers[player.answers.length - 1];
    player.pausedReactionMs = player.ready && (!player.busy || lastAnswer?.questionId !== player.currentQuestion.id)
      ? Math.max(0, window.WebGameRuntime.now() - player.questionShownAt) : 0;
  });
  session.paused = true;
  session.roundToken += 1;
  clearInterval(session.timerId);
  settlePlayers();
  [players.p1, players.p2].forEach((player) => {
    if (player.pendingCorrect) {
      player.questionSeq += 1;
      player.currentQuestion = makeQuestion(session.level, player.questionSeq);
    }
    player.pendingCorrect = false;
    void renderQuestion(player);
  });
  renderAllHud();
  return true;
}

async function resumeViewport() {
  if (!session.playing || !session.paused || !viewportGuard.isUsable()) return false;
  const token = ++session.roundToken;
  const ready = await Promise.all([renderQuestion(players.p1), renderQuestion(players.p2)]);
  if (!ready.every(Boolean) || token !== session.roundToken || !viewportGuard.isUsable()) return false;
  session.paused = false;
  session.levelDeadline = window.WebGameRuntime.now() + session.pausedRemainingMs;
  session.timerId = setInterval(tick, HUD_TICK_MS);
  [players.p1, players.p2].forEach((player) => { player.questionShownAt = window.WebGameRuntime.now() - player.pausedReactionMs; });
  renderAllHud();
  return true;
}

const viewportGuard = window.TGameSupport.createViewportGuard({
  minWidth: 700, minHeight: 500, landscape: true,
  onBlock: pauseForViewport, onResume: resumeViewport, onLeave: leaveGame,
});

// 須放在檔案最後。init() 使用上方所有 const，提早呼叫會觸發暫時性死區錯誤。
init();
