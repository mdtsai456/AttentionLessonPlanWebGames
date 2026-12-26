// 一局勇闖迷宮的流程：載入、每關倒數、換關、中場、視窗太窄時暫停、存檔、離開與再玩一次。
// 單人一條路、雙人兩條，走同一條程式；雙人共用倒數，各自連續作答（lane.js）。
// 起始關、存檔點與離開五款遊戲共用（shared/game-session.js）。

import { STAGE_COUNT, loadThemes, pickStageRules, stageItems } from "./questions.js";
import { preloadImages, preloadItems } from "./images.js";
import { SCENE_IMAGES, characterImages, createLane } from "./lane.js";
import { createViewportGuard } from "./viewport-guard.js";

const { MID_STAGE } = window.WebGameSession;
const LEVEL_MS = 60_000;
const TICK_MS = 200;


/**
 * 載入圖片與題目後開局。學生是登入的那幾位（WebGameAuth.players()），順序和 sides 相同。
 * @param {object} options
 * @param {'single'|'double'} options.mode
 * @param {{minWidth: number, minHeight: number, landscape?: boolean}} options.viewport 放得下畫面的最小視窗。
 * @param {Array<{root: HTMLElement, character: string, keys: Record<string, 'left'|'right'>, label?: string}>} options.sides
 *   每位玩家的畫面、角色、按鍵（event.code），與結果畫面上的稱呼。
 * @returns 每位玩家：getState()（含這一局六關的主題 stageRules），與 save(關卡)。
 */
export function createGame({ mode, viewport, sides }) {
  const now = () => window.WebGameRuntime.now();
  const lanes = sides.map(({ root, character }) => createLane(root, character));

  let themes = [];
  let stageRules = [];
  let startedAt = 0;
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
    for (let each = session.firstStage; each <= stage; each += 1) {
      const mine = answers.filter((answer) => answer.level === each);
      const ratio = mine.length ? mine.filter((answer) => answer.correct).length / mine.length : 0;
      values.push(Number(ratio.toFixed(4)));
    }
    return values.join(",");
  }

  /** 第 index 位玩家到第 stage 關結束為止的成績。 */
  function resultUpTo(index, stage) {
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
    return {
      startTime: toWallTime(startedAt),
      endTime: toWallTime(snapshot.endedAt),
      stats: Object.entries(stats).map(([name, value]) => ({ apiname: `TGame_${name}`, value })),
    };
  }

  const session = window.WebGameSession.create({
    gameId: "TGame",
    lessonId: "1140908_TGame",
    mode,
    // 每關一起倒數、一起結束，每位玩家打完的關數相同。
    completedStages: completedLevel,
    result: resultUpTo,
  });

  // --- 關卡 ---

  function startGame(from = 1) {
    session.begin(from);
    startedAt = now();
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
      void session.saveAll(STAGE_COUNT);
      return;
    }
    // 到中場就先送第 3 關，之後直接關掉頁面也保得住前三關。
    if (level === MID_STAGE) void session.saveAll(MID_STAGE);
    await session.intermission(level);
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
    result.focus();
    window.WebGameAudio?.playComplete();
  }

  // --- 視窗太窄時暫停 ---

  function pause() {
    tick(); // 時間剛到、畫面還沒更新時，先結束這一關，不停在剩 0 秒
    if (!playing) return false;
    if (paused) {
      // 按了「繼續」、圖片還沒好又縮小：重新顯示題目會取消那一次恢復，剩餘時間留著。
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
    return true;
  }

  const viewportGuard = createViewportGuard({ ...viewport, onBlock: pause, onResume: resume, onLeave: session.leave });

  // --- 操作 ---

  // 遊戲時鐘暫停時（例如確定離開、存檔中）不作答。
  const canChoose = () => playing && !paused && !window.WebGameRuntime.paused;

  function choose(index, side) {
    tick(); // 時間剛到、畫面還沒更新時，先結束這一關，不算這次作答
    if (playing) void lanes[index].choose(side, level);
  }

  document.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return; // 瀏覽器的快捷鍵不是作答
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
  // 結果畫面上不必再問。
  document.getElementById("leave-btn").addEventListener("click", () => (result.hidden ? session.leave() : session.exit()));
  // 結果畫面的「返回」不必再問。
  document.querySelector('[data-action="lobby"]').addEventListener("click", session.exit);
  document.querySelector('[data-action="restart"]').addEventListener("click", async ({ currentTarget }) => {
    currentTarget.disabled = true;
    await session.saveBeforeReplay();
    stageRules = pickStageRules(themes);
    // 新的一局換了主題：第一關的圖載好才開始。
    await waitForImages([preloadStage(1).then(() => [])]);
    currentTarget.disabled = false;
    startGame();
  });
  // 已開始、還沒打完六關就關掉頁面時，先跳瀏覽器的離開詢問。
  window.guardUnload(() => level > 0 && completedLevel() < STAGE_COUNT);

  async function load() {
    let from = 1;
    // 場景與角色現在就開始下載，不必等主題和起始關查回來。
    await waitForImages([...scenes, (async () => {
      // 題庫讀不到會丟出錯誤：等待畫面改成「遊戲資料載入失敗」與「重新載入」，不開局。
      [themes, from] = await Promise.all([loadThemes(), session.startStage()]);
      stageRules = pickStageRules(themes);
      await preloadStage(from);
      return [];
    })()]);
    lanes.forEach((lane) => lane.showPlayer());
    await window.showStageStart(from);
    startGame(from);
  }

  /**
   * 開局那一關的物品圖都有結果才 resolve：慢就一直等，載不到先重試兩次（和共用等待畫面的次數一樣），
   * 還是載不到的那幾張用文字卡（images.js）。
   */
  const preloadStage = (stage) => preloadItems(stageItems(stageRules[stage - 1]), 2);

  /**
   * 開局前等圖（共用的等待畫面）：sources 是場景圖的網址，加上開局前還要等的事（讀題庫、查起始關、第一關的物品圖）。慢就一直等，
   * 場景圖載入失敗或題庫讀不到才顯示錯誤與「重新載入」。蓋在結果畫面（12）上、離開鈕（210）下面，載入時仍按得到離開。
   * 收起等待畫面前把場景與角色的每一格解碼好：開局後才解碼會和第一題的物品圖搶，物品圖趕不上 0.3 秒就變文字卡。
   */
  const scenes = [...SCENE_IMAGES, ...sides.flatMap(({ character }) => characterImages(character))];
  const waitForImages = (sources) => window.WebGameImageWait.waitFor(sources, {
    zIndex: 15,
    afterLoad: () => preloadImages(scenes),
  });

  load().catch((error) => {
    // 等待畫面已改成錯誤訊息與「重新載入」，這裡不開局。
    console.error("勇闖迷宮沒有開局：", error);
  });
  runClock();

  return lanes.map((lane, index) => ({
    getState: () => ({ ...lane.getState(), level, playing, paused, seconds: Math.ceil(remainingMs() / 1000), stageRules }),
    save: (stage) => session.save(index, stage),
  }));
}
