// 一局漂浮泡泡的流程：載入、換關、中場、存檔、離開與再玩一次。
// 單人一位玩家、雙人兩位，走同一條路；每位玩家的題目、計時與分數各自獨立（shared/eft-player.js）。
// 起始關、存檔點與離開五款遊戲共用（shared/game-session.js）。

import { preloadEftAssets } from '../shared/eft-assets.js';
import { buildEftStats } from '../shared/eft-game-logic.js';
import { STAGE_COUNT, createEftPlayer } from '../shared/eft-player.js';

const { MID_STAGE } = window.WebGameSession;

/**
 * 載入素材後開局。學生是登入的那幾位（WebGameAuth.players()），順序和 sides 相同。
 * @param {{mode: 'single'|'double', sides: Array<{root: HTMLElement, keys: object}>}} options
 *   sides：每位玩家的畫面與按鍵。
 * @returns 每位玩家：shared/eft-player.js 的操作，加上 save(關卡)。
 */
export function createGame({ mode, sides }) {
    const players = sides.map((side, index) => createEftPlayer({ ...side, onStageEnd: (stage) => onStageEnd(index, stage) }));

    const session = window.WebGameSession.create({
        // 漂浮泡泡的成績與素材代號都是 EFT。
        gameId: 'EFT',
        lessonId: '1140908_EFT',
        mode,
        completedStages: (index) => players[index].completedStages(),
        // 成績只算到那一關結束為止。
        result(index, stage) {
            const { startTime, endTime, ...stats } = players[index].checkpointStats(stage);
            return { startTime, endTime, stats: buildEftStats(stats), assets: players[index].assetsSnapshot() };
        },
    });

    const restartButtons = document.querySelectorAll('[data-action="restart"]');

    /** 第 index 位玩家打完第 stage 關。兩人的題目長短不同，先打完的等另一位。 */
    function onStageEnd(index, stage) {
        const player = players[index];
        const everyoneDone = players.every((other) => other.completedStages() === stage);
        if (stage === STAGE_COUNT) {
            // 先看結果、送自己的成績；都打完才開放「再玩一次」，免得把還在玩的搭檔一起重設。
            player.finish();
            void session.save(index, STAGE_COUNT);
            restartButtons.forEach((button) => { button.disabled = !everyoneDone; });
            if (mode === 'single') restartButtons[0].focus();
            return;
        }
        // 到中場就先送自己的第 3 關，之後直接關掉頁面也保得住前三關。
        if (stage === MID_STAGE) void session.save(index, MID_STAGE);
        if (everyoneDone) void nextStage(stage);
        else player.setFeedback(`第 ${stage} 關已結束，等待另一位玩家`);
    }

    async function nextStage(stage) {
        await session.intermission(stage);
        players.forEach((player) => player.beginStage(stage + 1));
    }

    function startSession(stage = 1) {
        session.begin(stage);
        players.forEach((player) => player.startGame(stage));
    }

    // 每位都打完就不必再問：雙人的結果卡沒有「返回」，離開鈕是唯一的出口。
    document.getElementById('leave-btn').addEventListener('click', () => (
        players.every((player) => player.getState().phase === 'finished') ? session.exit() : session.leave()
    ));
    // 結果畫面的「返回」不必再問。
    document.querySelector('[data-action="lobby"]')?.addEventListener('click', session.exit);
    restartButtons.forEach((button) => button.addEventListener('click', async () => {
        await session.saveBeforeReplay();
        startSession();
    }));
    // 還沒打完六關就關掉頁面時，先跳瀏覽器的離開詢問。
    window.guardUnload(() => players.some((player) => !['intro', 'finished'].includes(player.getState().phase)));

    // 圖全部載完、起始關也查到了才請學生按「開始」，按了才同時出第一題；兩件事同時進行，載入畫面等到都好了才收。
    const slots = players.map((_, index) => index + 1);
    const startStage = session.startStage();
    preloadEftAssets(slots, ['assets/background.webp', startStage.then(() => [])]).then(async (reports) => {
        players.forEach((player, index) => player.setArrowAssets(reports[index]));
        const stage = await startStage;
        await window.showStageStart(stage);
        startSession(stage);
    }).catch((error) => {
        // 載入畫面已改成錯誤訊息與「重新載入」，這裡不開局。
        console.error('漂浮泡泡沒有開局：', error);
    });

    return players.map((player, index) => ({ ...player, save: (stage) => session.save(index, stage) }));
}
