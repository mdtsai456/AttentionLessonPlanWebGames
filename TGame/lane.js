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

// 站著的背影一張（<角色>-back.webp），走路的每一格合成一張（<角色>-walk.webp），由左到右、由上到下排成 6 × 4 格：
// 往前走 12 格、左轉 5 格、右轉 5 格。換格只移動背景的位置（style.css 的 .sprite），不換圖也不重新排版。
const SHEET = { columns: 6, rows: 4 };
const frames = (first, count) => Array.from({ length: count }, (_, index) => first + index);
const FRAMES = { walk: frames(0, 12), left: frames(12, 5), right: frames(17, 5) };

/** 一個角色的圖。character 例如 img/player1。 */
export const characterImages = (character) => [`${character}-back.webp`, `${character}-walk.webp`];

/**
 * @param {HTMLElement} root 這位玩家的畫面。
 * @param {string} character 角色，例如 img/player1（見 characterImages）。
 */
export function createLane(root, character) {
  const find = (selector) => root.querySelector(selector);
  const scene = find(".scene");
  const layers = root.querySelectorAll(".bg");
  const player = find(".player");
  const sprite = find(".sprite");
  const items = [find(".item-left"), find(".item-right")];
  const prompt = find(".prompt");
  const feedback = find(".feedback");
  const track = find(".progress-track"); // 只有雙人有
  const trackFill = find(".progress-fill");
  let shownHeight = "";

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
  // 這一題出現後跳過瀏覽器的離開詢問：學生可能不計時地看過題目，之後的作答（含答錯重試）不算反應時間。
  let seenUntimed = false;
  window.addEventListener("webgame:unload-prompt", () => { seenUntimed = true; });
  // 換題、暫停、恢復或關卡結束就加 1：還在等的舊動畫醒來發現號碼不同，就不再往下做。
  let run = 0;
  let walkTimer = 0;

  // --- 畫面 ---

  // 每 0.2 秒更新一次的幾格：內容沒變就不動，不讓瀏覽器重新排版。
  const texts = new Map();
  function setText(selector, text) {
    if (texts.get(selector) === text) return;
    texts.set(selector, text);
    const element = find(selector);
    if (element) element.textContent = text;
  }

  /** 更新關卡、題數與剩餘時間；兩種模式的版面不同，只更新畫面上有的那幾格。remaining 是這一關還剩的比例。 */
  function showClock({ level, seconds, remaining }) {
    setText(".level-box", `${level} / ${STAGE_COUNT}`);
    setText(".timer-box", `${seconds} 秒`);
    setText(".round", `第 ${questionCount + 1} 題・剩餘 ${seconds} 秒（第 ${level} / ${STAGE_COUNT} 關）`);
    if (!track) return;
    const height = ((level - remaining) / STAGE_COUNT).toFixed(3);
    if (height === shownHeight) return;
    shownHeight = height;
    track.setAttribute("aria-valuenow", Math.round(height * 100));
    trackFill.style.transform = `scaleY(${height})`;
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

  function showBack() {
    clearInterval(walkTimer);
    sprite.classList.remove("is-moving");
    sprite.style.backgroundPosition = "";
  }

  function showFrame(index) {
    const column = index % SHEET.columns;
    const row = Math.floor(index / SHEET.columns);
    sprite.style.backgroundPosition = `${column / (SHEET.columns - 1) * 100}% ${row / (SHEET.rows - 1) * 100}%`;
  }

  function animatePlayer(indexes, frameMs) {
    clearInterval(walkTimer);
    let step = 0;
    sprite.classList.add("is-moving");
    showFrame(indexes[0]);
    walkTimer = setInterval(() => {
      step = (step + 1) % indexes.length;
      showFrame(indexes[step]);
    }, frameMs);
  }

  /** 角色與路口回到出題時的樣子。hidden：先不顯示，等新的物品圖好了再淡入。 */
  function resetScene(hidden = false) {
    showBack();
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
    seenUntimed = false;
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

  /** 開局的圖都載好了才引用角色圖，頁面不自己另外發請求（shared/image-wait.js）。 */
  function showPlayer() {
    const [back, walk] = characterImages(character).map((src) => `url("${new URL(src, location.href).href}")`);
    sprite.style.setProperty("--back", back);
    sprite.style.setProperty("--walk", walk);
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
    if (!seenUntimed) reactionSamples.push(now() - shownAt);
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
    animatePlayer(FRAMES.walk, WALK_FRAME_MS);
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
    animatePlayer(FRAMES[direction], TURN_FRAME_MS);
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
    showPlayer,
    showQuestion,
    /** 到目前為止的成績。之後的作答不會改到它。 */
    snapshot: () => ({ score, answers: [...answers], reactionSamples: [...reactionSamples] }),
    startLevel,
  };
}
