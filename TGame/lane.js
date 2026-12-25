// 勇闖迷宮的一條路：一位玩家的角色、T 字路口、左右兩個物品、作答與分數。單人一條，雙人兩條。
// 每個路口用同一張背景：按鍵後先換成靠近的視角，答對再換成左轉或右轉，角色同時走過去；
// 走完回到原本的視角，只換物品與題目。關卡時間、換關與存檔在 tgame.js。

import { STAGE_COUNT, makeQuestion } from "./questions.js";
import { showItems } from "./images.js";

const NEAR_MS = 1080;
const TURN_MS = 650;
const ARRIVE_MS = 320;
const WALK_FRAME_MS = 90;
const TURN_FRAME_MS = 130;

export const SCENE_IMAGES = ["Back", "Near", "TurnLeft", "TurnRight"].map((name) => `img/TGame${name}.webp`);

const now = () => window.WebGameRuntime.now();
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** 角色的圖：base 是 img/player1 或 img/player2。 */
function characterSprites(base) {
  const frames = (path, count) =>
    Array.from({ length: count }, (_, index) => `${base}/${path}${String(index + 1).padStart(2, "0")}.webp`);
  return {
    back: `${base}/playerBack.webp`,
    walk: frames("walk/playerBackWalk", 12),
    left: frames("walkLeft/playerTurnLeftWalk", 5),
    right: frames("walkRight/playerTurnRightWalk", 5),
  };
}

/**
 * @param {HTMLElement} root 這位玩家的畫面。
 * @param {string} character 角色圖的資料夾，例如 img/player1。
 */
export function createLane(root, character) {
  const find = (selector) => root.querySelector(selector);
  const scene = find(".scene");
  const layers = root.querySelectorAll(".bg");
  const player = find(".player");
  const playerImage = find(".player img");
  const items = [find(".item-left"), find(".item-right")];
  const prompt = find(".prompt");
  const feedback = find(".feedback");
  const sprites = characterSprites(character);

  let score = 0;
  let answers = []; // { level, correct }
  let reactionSamples = [];

  let rule = null;
  let question = null;
  let questionCount = 0; // 這一關已走過幾個路口
  let ready = false; // 兩個物品都看得到
  // thinking（可以作答）→ walking（已作答，走過去）→ 答對換題後 arriving → thinking
  let step = "thinking";
  let shownAt = 0; // 題目從什麼時候開始算反應時間
  let thoughtMs = 0; // 暫停前已經想了多久
  // 換題、暫停、恢復或關卡結束就加 1：還在等的舊動畫醒來發現號碼不同，就不再往下做。
  let run = 0;
  let walkTimer = 0;

  // --- 畫面 ---

  function setText(selector, text) {
    const element = find(selector);
    if (element && element.textContent !== text) element.textContent = text;
  }

  /** 更新關卡、題數與剩餘時間；兩種模式的版面不同，只更新畫面上有的那幾格。remaining 是這一關還剩的比例。 */
  function showClock({ level, seconds, remaining }) {
    setText(".level-box", `${level} / ${STAGE_COUNT}`);
    setText(".timer-box", `${seconds} 秒`);
    setText(".round", `第 ${questionCount + 1} 題・剩餘 ${seconds} 秒（第 ${level} / ${STAGE_COUNT} 關）`);
    const track = find(".progress-track");
    if (!track) return;
    const percent = (level - remaining) / STAGE_COUNT * 100;
    track.setAttribute("aria-valuenow", Math.round(percent));
    find(".progress-fill").style.transform = `scaleY(${percent / 100})`;
  }

  const showScore = () => setText(".score-box", `${score} 分`);

  function showFeedback(correct) {
    window.WebGameAudio?.[correct ? "playCorrect" : "playWrong"]();
    feedback.textContent = correct ? "答對了！" : "答錯了";
    feedback.classList.add("is-show", correct ? "is-correct" : "is-wrong");
  }

  function hideFeedback() {
    feedback.classList.remove("is-show", "is-correct", "is-wrong");
    feedback.textContent = "";
  }

  // 轉彎時底下留著靠近的視角，淡入淡出才不會露出原本的路口。
  function showView(...names) {
    layers.forEach((layer) => layer.classList.toggle("is-show", layer.dataset.bg === "back" || names.includes(layer.dataset.bg)));
  }

  function animatePlayer(frames, frameMs) {
    clearInterval(walkTimer);
    let frame = 0;
    playerImage.src = frames[0];
    walkTimer = setInterval(() => {
      frame = (frame + 1) % frames.length;
      playerImage.src = frames[frame];
    }, frameMs);
  }

  /** 角色與路口回到出題時的樣子。hidden：先不顯示，等新的物品圖好了再淡入。 */
  function resetScene(hidden = false) {
    clearInterval(walkTimer);
    playerImage.src = sprites.back;
    player.classList.remove("is-walk-left", "is-walk-right", "is-walk-forward", "is-arrive");
    scene.classList.remove("is-near", "is-turning", "is-arrive");
    player.classList.toggle("is-snap", hidden);
    scene.classList.toggle("is-snap", hidden);
    showView();
  }

  // --- 出題與作答 ---

  function nextQuestion() {
    question = makeQuestion(rule);
    thoughtMs = 0;
  }

  /** 停下動畫，顯示目前的題目；兩個物品都看得到才能作答。等待期間又換題、暫停或結束就回 false。 */
  async function showQuestion() {
    const current = ++run;
    ready = false;
    items.forEach((item) => item.classList.add("is-fading"));
    prompt.textContent = question.prompt;
    if (!await showItems(items, question.items, () => current === run)) return false;
    ready = true;
    shownAt = now() - thoughtMs;
    items.forEach((item) => item.classList.remove("is-fading"));
    return true;
  }

  function stop() {
    run += 1;
    step = "thinking";
    hideFeedback();
    resetScene();
  }

  /** 新的一局：分數與作答紀錄歸零。 */
  function reset() {
    score = 0;
    answers = [];
    reactionSamples = [];
    showScore();
  }

  function startLevel(nextRule) {
    rule = nextRule;
    questionCount = 0;
    prompt.hidden = false;
    stop();
    nextQuestion();
    void showQuestion();
  }

  function endLevel() {
    stop();
    prompt.hidden = true;
  }

  /** 選左邊或右邊。答錯走回原位再選一次，答對走到下一個路口。 */
  async function choose(direction, level) {
    if (step !== "thinking" || !ready) return;
    const correct = direction === question.correct;
    reactionSamples.push(now() - shownAt);
    answers.push({ level, correct });
    if (correct) {
      score += 1;
      showScore();
    }
    showFeedback(correct);

    let current = ++run;
    step = "walking";
    player.classList.remove("is-arrive");
    scene.classList.remove("is-arrive");
    void player.offsetWidth; // 讓瀏覽器先套用移除，走路動畫才會從頭播
    player.classList.add(`is-walk-${direction}`, "is-walk-forward");
    scene.classList.add("is-near");
    showView("near");
    animatePlayer(sprites.walk, WALK_FRAME_MS);
    await wait(NEAR_MS);
    if (current !== run) return;

    if (!correct) {
      stop();
      thoughtMs = 0;
      shownAt = now();
      return;
    }

    player.classList.remove("is-walk-forward");
    scene.classList.add("is-turning");
    showView("near", `turn-${direction}`);
    animatePlayer(sprites[direction], TURN_FRAME_MS);
    await wait(TURN_MS);
    if (current !== run) return;

    step = "arriving";
    questionCount += 1;
    nextQuestion();
    hideFeedback();
    resetScene(true);
    const shown = showQuestion();
    current = run;
    await Promise.all([wait(40), shown]);
    if (current !== run) return;
    shownAt = now();
    for (const element of [player, scene]) {
      element.classList.remove("is-snap");
      element.classList.add("is-arrive");
    }
    await wait(ARRIVE_MS);
    if (current === run) step = "thinking";
  }

  /** 停在目前的題目，已經想了多久先記著；答對後走到一半的，直接換成下一題。*/
  function pause() {
    thoughtMs = ready && step !== "walking" ? now() - shownAt : 0;
    if (step === "walking" && answers.at(-1).correct) {
      questionCount += 1;
      nextQuestion();
    }
    stop();
    void showQuestion();
  }

  return {
    choose,
    endLevel,
    getState: () => ({ question, questionCount, ready, score, answers, reactionSamples }),
    pause,
    reset,
    /** 暫停結束，接著算反應時間。先呼叫 showQuestion，物品都看得到了才呼叫這個。 */
    resume: () => { shownAt = now() - thoughtMs; },
    showClock,
    showQuestion,
    /** 到目前為止的成績。之後的作答不會改到它。 */
    snapshot: () => ({ score, answers: [...answers], reactionSamples: [...reactionSamples] }),
    sprites: [sprites.back, ...sprites.walk, ...sprites.left, ...sprites.right],
    startLevel,
  };
}
