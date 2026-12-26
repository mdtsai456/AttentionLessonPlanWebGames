// 一局動物追擊令的流程：載入、練習、換關、中場、存檔、離開與再玩一次。
// 單人一位玩家、雙人兩位，走同一條路；雙人各自出題計分，每關一起開始、一起換關（player.js）。
// 起始關、存檔點與離開五款遊戲共用（shared/game-session.js）。

import { STAGE_COUNT, createPlayer } from './player.js';

const { MID_STAGE } = window.WebGameSession;
const CROSSHAIR = 'assets/crosshair.webp';

/**
 * 載入素材後開局。學生是登入的那幾位（WebGameAuth.players()），順序和 sides 相同。
 * 網址帶 ?mode=practice 時先練習；練習不送成績，也不查這個課次的進度。
 * @param {{mode: 'single'|'double', background: string, startHint: string, sides: object[]}} options
 *   sides：每位玩家的畫面與按鍵（createPlayer 的 root、moveKeys、answerKeys、answerLabel）。
 * @returns 每位玩家：player.js 的操作，加上 save(關卡)。
 */
export function createGame({ mode, background, startHint, sides }) {
  let practice = new URLSearchParams(window.location.search).get('mode') === 'practice';

  const players = sides.map((side, index) => createPlayer({
    ...side,
    startHint,
    onStageEnd: (stage) => onStageEnd(index, stage),
  }));

  const session = window.WebGameSession.create({
    // 動物追擊令的成績與素材代號都是 DAT。
    gameId: 'DAT',
    lessonId: '1140908_DAT',
    mode,
    // 練習不送成績：當成一關都沒打完，離開與再練習一次都沒有要存的。
    completedStages: (index) => (practice ? 0 : players[index].completedStages()),
    result: (index, stage) => ({ ...players[index].checkpoint(stage), assets: players[index].assetsSnapshot() }),
  });

  const allFinished = () => players.every((player) => player.getState().phase === 'finished');

  // --- 換關 ---

  const results = document.querySelector('[data-ui="results"]');
  const restartButtons = document.querySelectorAll('[data-action="restart"]');
  const startGameButtons = document.querySelectorAll('[data-action="start-game"]');

  /** 第 index 位玩家打完第 stage 關（或練習）。兩人的最後一題不一定同時結束，先打完的等另一位。 */
  function onStageEnd(index, stage) {
    const player = players[index];
    if (practice || stage === STAGE_COUNT) {
      player.finish();
      if (!practice) void session.save(index, STAGE_COUNT);
      // 都打完才開放「再玩一次」，免得把還在玩的搭檔一起重設。
      if (mode === 'single') results.focus();
      if (allFinished()) restartButtons.forEach((button) => { button.disabled = false; });
      return;
    }
    // 到中場就先送自己的第 3 關，之後直接關掉頁面也保得住前三關。
    if (stage === MID_STAGE) void session.save(index, MID_STAGE);
    if (players.every((other) => other.completedStages() === stage)) void nextStage(stage);
    else player.setFeedback(`第 ${stage} 關已結束，等待另一位玩家`);
  }

  async function nextStage(stage) {
    await session.intermission(stage);
    players.forEach((player) => player.beginStage(stage + 1));
  }

  // --- 開局 ---

  function startSession(startStage = 1) {
    // 練習不送成績，不算一局（開一局會在背景替每位學生拿成績票，見 shared/game-session.js）。
    if (!practice) session.begin(startStage);
    restartButtons.forEach((button) => {
      button.textContent = practice ? '再練習一次' : '再玩一次';
      button.disabled = true;
      button.hidden = false;
    });
    startGameButtons.forEach((button) => { button.hidden = !practice; });
    players.forEach((player) => player.start({ practice, startStage }));
  }

  async function load() {
    // 查起始關和載圖同時進行。
    const startStage = practice ? Promise.resolve(1) : session.startStage();
    // 背景、準心與內建兔子載完才開局，慢也一直等（共用的等待畫面）。
    // 蓋在場景上、離開鈕（210）下面，載入時仍按得到離開。
    await window.WebGameImageWait.waitFor([background, CROSSHAIR, window.DatAssets.FALLBACK_ANIMAL], {
      zIndex: 200,
      // 內建的圖好了才換上每位玩家的第一張動物：老師上傳的圖 5 秒內載不到就換成內建兔子（player.loadAnimals）。
      // 起始關也等到了才收起等待畫面。
      afterLoad: () => Promise.all([
        startStage,
        ...players.map((player, index) => player.loadAnimals(index + 1)),
      ]),
    });
    document.querySelectorAll('[data-ui="crosshair"]').forEach((image) => { image.src = CROSSHAIR; });
    startSession(await startStage);
    delete document.querySelector('.game').dataset.loading;
  }

  // --- 按鈕 ---

  // 每位都打完（或練習完）就不必再問。
  const leave = () => (allFinished() ? session.exit() : session.leave());

  document.getElementById('leave-btn').addEventListener('click', leave);
  document.querySelectorAll('[data-action="lobby"]').forEach((button) => button.addEventListener('click', leave));
  restartButtons.forEach((button) => button.addEventListener('click', async () => {
    await session.saveBeforeReplay();
    startSession();
  }));
  startGameButtons.forEach((button) => button.addEventListener('click', async () => {
    // 查進度可能要幾秒，這段時間不能再開一次練習。
    [...startGameButtons, ...restartButtons].forEach((other) => { other.hidden = true; });
    const startStage = await session.startStage();
    practice = false;
    // 重新整理時留在正式遊戲，不回到練習。
    window.history.replaceState(null, '', '?mode=game');
    startSession(startStage);
  }));

  // 還沒打完就關掉頁面時，先跳瀏覽器的離開詢問。
  window.guardUnload(() => players.some((player) => !['loading', 'finished'].includes(player.getState().phase)));

  load().catch((error) => {
    // 等待畫面已改成錯誤訊息與「重新載入」，這裡不開局。
    console.error('動物追擊令沒有開局：', error);
  });
  requestAnimationFrame(function frame(time) {
    players.forEach((player) => player.tick(time));
    // 任一位對到動物，兩位同時開始這一關的第一題。
    if (players.some((player) => player.isAimed())) players.forEach((player) => player.ask());
    requestAnimationFrame(frame);
  });

  return players.map((player, index) => ({ ...player, save: (stage) => session.save(index, stage) }));
}
