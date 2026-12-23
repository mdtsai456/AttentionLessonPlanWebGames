// 一局動物追擊令的流程：載入、練習、換關、中場、存檔、離開與再玩一次。
// 單人一位玩家、雙人兩位，走同一條路；雙人各自出題計分，每關一起開始、一起換關（player.js）。

import { STAGE_COUNT, createPlayer } from './player.js';

const MID_STAGE = 3;

/**
 * 載入素材後開局。學生是登入的那幾位（WebGameAuth.players()），順序和 sides 相同。
 * 網址帶 ?mode=practice 時先練習；練習不送成績，也不查這個課次的進度。
 * @param {{mode: 'single'|'double', background: string, startHint: string, sides: object[]}} options
 *   sides：每位玩家的畫面與按鍵（createPlayer 的 root、moveKeys、answerKeys、answerLabel）。
 * @returns 每位玩家：player.js 的操作，加上 save(關卡)。
 */
export function createGame({ mode, background, startHint, sides }) {
  let practice = new URLSearchParams(window.location.search).get('mode') === 'practice';
  // 這一局的 submissionId：中場先送的第 3 關與打完的第 6 關共用，後端用較高關卡更新同一列。
  // 雙人兩位共用一個，後端用它和兩位學生推導 pair_id，把兩筆配成同一局（#196）。
  let playId = '';
  // 從第 4 關開始的一局沒有自己的第 3 關（那一列已在後端）。
  let firstStage = 1;

  const players = sides.map((side, index) => {
    const player = createPlayer({
      ...side,
      startHint,
      onStageEnd: (stage) => onStageEnd(players[index], stage),
    });
    return { ...player, save: (stage) => save(player, index, stage) };
  });

  // --- 成績 ---

  // 同一關或更低的關卡已送過（或正在送）時，WebGameOutbox.submit 不另送，所以中場、離開、打完都直接呼叫。
  // 後端收下回 true。
  function save(player, index, stage) {
    const { grade, school, caseId, currentDay } = window.WebGameAuth.players()[index];
    return window.WebGameOutbox.submit({
      // 動物追擊令的成績與素材代號都是 DAT。
      lessonId: '1140908_DAT',
      data: {
        grade,
        school,
        caseId,
        currentDay,
        ...player.checkpoint(stage),
        mode,
        submissionId: playId,
        assets: player.assetsSnapshot(),
      },
    }, { player: index + 1 });
  }

  /** 每位玩家存自己到得了的檢查點：打完六關存第 6 關，過了中場存第 3 關。都存好才算成功。 */
  async function saveCheckpoints() {
    if (practice) return true;
    const saved = await Promise.all(players.map((player) => {
      const completed = player.completedStages();
      if (completed === STAGE_COUNT) return player.save(STAGE_COUNT);
      return completed >= MID_STAGE && firstStage <= MID_STAGE ? player.save(MID_STAGE) : true;
    }));
    return saved.every(Boolean);
  }

  const exit = () => window.saveAndExit(saveCheckpoints);
  const allFinished = () => players.every((player) => player.getState().phase === 'finished');

  // --- 換關 ---

  const restartButtons = document.querySelectorAll('[data-action="restart"]');
  const startGameButtons = document.querySelectorAll('[data-action="start-game"]');

  /** player 打完第 stage 關（或練習）。兩人的最後一題不一定同時結束，先打完的等另一位。 */
  function onStageEnd(player, stage) {
    if (practice || stage === STAGE_COUNT) {
      player.finish();
      if (!practice) void player.save(STAGE_COUNT);
      // 都打完才開放「再玩一次」，免得把還在玩的搭檔一起重設。
      if (allFinished()) restartButtons.forEach((button) => { button.disabled = false; });
      return;
    }
    // 到中場就先送自己的第 3 關，之後直接關掉頁面也保得住前三關。
    if (stage === MID_STAGE) void player.save(MID_STAGE);
    if (players.every((other) => other.completedStages() === stage)) void nextStage(stage);
    else player.setFeedback(`第 ${stage} 關已結束，等待另一位玩家`);
  }

  async function nextStage(stage) {
    if (stage === MID_STAGE) await window.showMidBreak(exit);
    else await window.showStageClear(stage);
    players.forEach((player) => player.beginStage(stage + 1));
  }

  // --- 開局 ---

  function startSession(startStage = 1) {
    firstStage = startStage;
    // 練習不送成績，不用產生 submissionId（產生時會在背景替每位學生拿這一局的成績票，見 shared/api.js）。
    playId = practice ? '' : window.WebGameApi.newSubmissionId();
    restartButtons.forEach((button) => {
      button.textContent = practice ? '再練習一次' : '再玩一次';
      button.disabled = true;
      button.hidden = false;
    });
    startGameButtons.forEach((button) => { button.hidden = !practice; });
    players.forEach((player) => player.start({ practice, startStage }));
  }

  // 同一個課次每位都只完成前半才從第 4 關開始；查不到或超過 5 秒都從第 1 關開始。
  const slots = players.map((_, index) => index + 1);
  const findStartStage = () => window.WebGameSecondHalf.startStage('DAT', { mode, slots });

  async function load() {
    const [startStage] = await Promise.all([
      practice ? 1 : findStartStage(),
      window.DatAssets.preload(background),
      window.DatAssets.preload('assets/crosshair.webp'),
      ...players.map((player, index) => player.loadAnimals(slots[index])),
    ]);
    startSession(startStage);
    delete document.querySelector('.game').dataset.loading;
  }

  // --- 按鈕 ---

  // 每位都打完（或練習完）就不必再問。
  async function leave() {
    if (allFinished() || await window.confirmLeave()) await exit();
  }

  document.getElementById('leave-btn').addEventListener('click', leave);
  document.querySelectorAll('[data-action="lobby"]').forEach((button) => button.addEventListener('click', leave));
  restartButtons.forEach((button) => button.addEventListener('click', async () => {
    await window.saveBeforeReplay(saveCheckpoints);
    startSession();
  }));
  startGameButtons.forEach((button) => button.addEventListener('click', async () => {
    // 查進度可能要幾秒，這段時間不能再開一次練習。
    [...startGameButtons, ...restartButtons].forEach((other) => { other.hidden = true; });
    const startStage = await findStartStage();
    practice = false;
    // 重新整理時留在正式遊戲，不回到練習。
    window.history.replaceState(null, '', '?mode=game');
    startSession(startStage);
  }));

  // 還沒打完就關掉頁面時，先跳瀏覽器的離開詢問。
  window.guardUnload(() => players.some((player) => !['loading', 'finished'].includes(player.getState().phase)));

  void load();
  requestAnimationFrame(function frame(time) {
    players.forEach((player) => player.tick(time));
    // 任一位對到動物，兩位同時開始這一關的第一題。
    if (players.some((player) => player.isAimed())) players.forEach((player) => player.ask());
    requestAnimationFrame(frame);
  });

  return players;
}
