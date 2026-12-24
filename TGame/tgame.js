// 一局勇闖迷宮的流程：載入、每關倒數、換關、中場、視窗太窄時暫停、存檔、離開與再玩一次。
// 單人一條路、雙人兩條，走同一條程式；雙人共用倒數，各自連續作答（lane.js）。

import { STAGE_COUNT, loadThemes, pickStageRules, stageItems } from "./questions.js";
import { preloadImages, preloadItems } from "./images.js";
import { SCENE_IMAGES, createLane } from "./lane.js";
import { createViewportGuard } from "./viewport-guard.js";

const MID_STAGE = 3;
const LEVEL_MS = 60_000;
const TICK_MS = 200;
const PRELOAD_TIMEOUT_MS = 8000;

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * 載入圖片與題目後開局。學生是登入的那幾位（WebGameAuth.players()），順序和 sides 相同。
 * @param {object} options
 * @param {'single'|'double'} options.mode
 * @param {{minWidth: number, minHeight: number, landscape?: boolean}} options.viewport 放得下畫面的最小視窗。
 * @param {Array<{root: HTMLElement, character: string, keys: Record<string, 'left'|'right'>, label?: string}>} options.sides
 *   每位玩家的畫面、角色圖資料夾、按鍵（event.code），與結果畫面上的稱呼。
 * @returns 每位玩家：getState()，與 save(關卡)。
 */
export function createGame({ mode, viewport, sides }) {
  const now = () => window.WebGameRuntime.now();
  const lanes = sides.map(({ root, character }) => createLane(root, character));

  let themes = null;
  let stageRules = [];
  // 這一局的 submissionId：中場先送的第 3 關與打完的第 6 關共用，後端用較高關卡更新同一列。
  // 雙人兩位共用一個，後端用它和兩位學生推導 pair_id，把兩筆配成同一局（#196）。
  let playId = "";
  let startedAt = 0;
  // 從第 4 關開始的一局沒有自己的第 3 關（那一列已在後端）。
  let firstLevel = 1;
  // 每關結束時的成績快照。重送也用它：中場那次沒送成、打到第 5 關才離開時，不混入之後的作答與時間。
  let stageSnapshots = [];

  let level = 0;
  let playing = false; // 關卡在進行；載入、過關畫面、中場與結果畫面時是 false
  let paused = false; // 視窗太窄而暫停
  let deadline = 0;
  let pausedMs = 0; // 暫停時還剩多久

  const remainingMs = () => (paused ? pausedMs : Math.max(0, deadline - now()));
  const completedLevel = () => (playing ? level - 1 : level);

  // --- 成績 ---

  const takeSnapshot = () => ({ endedAt: now(), lanes: lanes.map((lane) => lane.snapshot()) });

  function levelAccuracy(answers, stage) {
    const values = [];
    for (let each = firstLevel; each <= stage; each += 1) {
      const mine = answers.filter((answer) => answer.level === each);
      const ratio = mine.length ? mine.filter((answer) => answer.correct).length / mine.length : 0;
      values.push(Number(ratio.toFixed(4)));
    }
    return values.join(",");
  }

  // 同一關或更低的關卡已送過（或正在送）時，WebGameOutbox.submit 不另送，所以中場、離開、打完都直接呼叫。
  // 後端收下回 true。
  function save(index, stage) {
    const { grade, caseId, school, currentDay } = window.WebGameAuth.players()[index];
    const snapshot = stageSnapshots[stage] ?? takeSnapshot();
    const { score, answers, reactionSamples } = snapshot.lanes[index];
    const { toWallTime } = window.WebGameRuntime;
    const stats = {
      correct: score,
      wrong: answers.length - score,
      accuracy: answers.length ? score / answers.length : 0,
      duration: snapshot.endedAt - startedAt,
      stage,
      levelAccuracy: levelAccuracy(answers, stage),
      // 沒有任何作答記錄時送 null（而不是 0），讓老師後台顯示「—」而非「0.0秒」。
      avgReactionMs: reactionSamples.length
        ? reactionSamples.reduce((sum, value) => sum + value, 0) / reactionSamples.length
        : null,
      questionCount: answers.length,
    };
    return window.WebGameOutbox.submit({
      lessonId: "1140908_TGame",
      data: {
        grade,
        caseId,
        school,
        currentDay,
        startTime: toWallTime(startedAt),
        endTime: toWallTime(snapshot.endedAt),
        mode,
        submissionId: playId,
        stats: Object.entries(stats).map(([name, value]) => ({ apiname: `TGame_${name}`, value })),
      },
    }, { player: index + 1 });
  }

  const saveAll = async (stage) => (await Promise.all(lanes.map((_, index) => save(index, stage)))).every(Boolean);

  /** 存到得了的檢查點：打完六關存第 6 關，過了中場存第 3 關。每位都存好才算成功。 */
  function saveCheckpoint() {
    const completed = completedLevel();
    if (completed === STAGE_COUNT) return saveAll(STAGE_COUNT);
    return completed >= MID_STAGE && firstLevel <= MID_STAGE ? saveAll(MID_STAGE) : true;
  }

  const exit = () => window.saveAndExit(saveCheckpoint);

  // --- 關卡 ---

  function startGame(from = 1) {
    playId = window.WebGameApi.newSubmissionId();
    startedAt = now();
    firstLevel = from;
    stageSnapshots = [];
    result.hidden = true;
    lanes.forEach((lane) => lane.reset());
    startLevel(from);
  }

  function startLevel(next) {
    level = next;
    playing = true;
    deadline = now() + LEVEL_MS;
    stageRules.slice(level - 1, level + 1).forEach((rule) => preloadItems(stageItems(rule)));
    lanes.forEach((lane) => lane.startLevel(stageRules[level - 1]));
    showClock();
    viewportGuard.update();
  }

  function showClock() {
    const ms = remainingMs();
    const clock = { level, seconds: Math.ceil(ms / 1000), remaining: ms / LEVEL_MS };
    lanes.forEach((lane) => lane.showClock(clock));
  }

  function tick() {
    if (!playing || paused) return;
    showClock();
    if (now() >= deadline) void endLevel();
  }

  /** 每 TICK_MS 更新一次，關卡剩不到這麼久時改在截止那一刻醒來，每關才不會多出零頭。 */
  function runClock() {
    tick();
    setTimeout(runClock, playing && !paused ? Math.min(TICK_MS, remainingMs()) : TICK_MS);
  }

  async function endLevel() {
    playing = false;
    viewportGuard.hide();
    lanes.forEach((lane) => lane.endLevel());
    stageSnapshots[level] = takeSnapshot();
    if (level === STAGE_COUNT) {
      showResult();
      void saveAll(STAGE_COUNT);
      return;
    }
    if (level === MID_STAGE) {
      // 到中場就先送第 3 關，之後直接關掉頁面也保得住前三關。
      void saveAll(MID_STAGE);
      await window.showMidBreak(exit);
    } else {
      await window.showStageClear(level);
    }
    startLevel(level + 1);
  }

  const result = document.getElementById("result");

  function showResult() {
    result.querySelectorAll(".result-score").forEach((element, index) => {
      const { score, answers } = lanes[index].getState();
      const { label } = sides[index];
      element.textContent = `${label ? `${label}：` : ""}${score} / ${answers.length} 分`;
    });
    result.hidden = false;
    window.WebGameAudio?.playComplete();
  }

  // --- 視窗太窄時暫停 ---

  function pause() {
    tick(); // 時間剛到、畫面還沒更新時，先結束這一關，不停在剩 0 秒
    if (!playing) return false;
    if (paused) {
      // 按了「繼續」、圖片還沒好又縮小：重新顯示題目會取消那一次恢復，剩餘時間與想了多久都留著。
      lanes.forEach((lane) => void lane.showQuestion());
      return true;
    }
    pausedMs = remainingMs();
    paused = true;
    lanes.forEach((lane) => lane.pause());
    showClock();
    return true;
  }

  async function resume() {
    const shown = await Promise.all(lanes.map((lane) => lane.showQuestion()));
    if (!shown.every(Boolean) || !viewportGuard.isUsable()) return false;
    paused = false;
    deadline = now() + pausedMs;
    lanes.forEach((lane) => lane.resume());
    return true;
  }

  async function leave() {
    if (await window.confirmLeave()) await exit();
  }

  const viewportGuard = createViewportGuard({ ...viewport, onBlock: pause, onResume: resume, onLeave: leave });

  // --- 操作 ---

  // 遊戲時鐘暫停時（例如確定離開、存檔中）不作答。
  const canChoose = () => playing && !paused && !window.WebGameRuntime.paused;

  function choose(index, side) {
    tick(); // 時間剛到、畫面還沒更新時，先結束這一關，不算這次作答
    if (playing) void lanes[index].choose(side, level);
  }

  document.addEventListener("keydown", (event) => {
    // 用 event.code 判斷實體按鍵：開著注音等輸入法時，按 A 的 event.key 不是 "a"（例如「ㄇ」），用 key 會收不到。
    const index = sides.findIndex(({ keys }) => event.code in keys);
    if (index < 0 || event.repeat || !canChoose()) return;
    event.preventDefault();
    choose(index, sides[index].keys[event.code]);
  });
  // 觸控與滑鼠：點自己畫面的左半邊選左、右半邊選右，按下的當下就算（和 keydown 同一個時機）。
  // 每根手指各算一次，兩位玩家可以同時點；畫面上的按鈕（離開、結算）照常是按鈕。
  sides.forEach(({ root }, index) => root.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest("button") || !canChoose()) return;
    const { left, width } = root.getBoundingClientRect();
    choose(index, event.clientX < left + width / 2 ? "left" : "right");
  }));
  document.getElementById("leave-btn").addEventListener("click", leave);
  // 結果畫面的「返回」不必再問。
  document.querySelector('[data-action="lobby"]').addEventListener("click", exit);
  document.querySelector('[data-action="restart"]').addEventListener("click", async ({ currentTarget }) => {
    currentTarget.disabled = true;
    await window.saveBeforeReplay(saveCheckpoint);
    stageRules = pickStageRules(themes);
    // 新的一局換了主題：第一關的圖先載好，不然第一題會先出現文字卡。
    await preloadStage(1);
    currentTarget.disabled = false;
    startGame();
  });
  // 已開始、還沒打完六關就關掉頁面時，先跳瀏覽器的離開詢問。
  window.guardUnload(() => level > 0 && completedLevel() < STAGE_COUNT);

  async function load() {
    const scenes = preloadImages([...SCENE_IMAGES, ...lanes.flatMap((lane) => lane.sprites)]);
    // 同一個課次每位都只完成前半才從第 4 關開始；查不到或超過 5 秒都從第 1 關開始。
    const [loadedThemes, from] = await Promise.all([
      loadThemes(),
      window.WebGameSecondHalf.startStage("TGame", { mode, slots: lanes.map((_, index) => index + 1) }),
    ]);
    themes = loadedThemes;
    if (!themes) showToast("讀取不到 主題資料.csv，改用預設題目");
    stageRules = pickStageRules(themes);
    await Promise.all([Promise.race([scenes, wait(PRELOAD_TIMEOUT_MS)]), preloadStage(from)]);
    startGame(from);
  }

  /** 等這一關的物品圖載好，最多等 PRELOAD_TIMEOUT_MS；來不及的那幾張先用文字卡。 */
  function preloadStage(stage) {
    return Promise.race([preloadItems(stageItems(stageRules[stage - 1])), wait(PRELOAD_TIMEOUT_MS)]);
  }

  function showToast(message) {
    const toast = document.getElementById("toast");
    toast.textContent = message;
    toast.classList.add("is-show");
    setTimeout(() => toast.classList.remove("is-show"), 4500);
  }

  void load();
  runClock();

  return lanes.map((lane, index) => ({
    getState: () => ({ ...lane.getState(), level, playing, paused, seconds: Math.ceil(remainingMs() / 1000) }),
    save: (stage) => save(index, stage),
  }));
}
