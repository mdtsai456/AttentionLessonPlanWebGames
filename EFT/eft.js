// 一局漂浮泡泡的流程：載入、換關、中場、存檔、離開與再玩一次。
// 單人一位玩家、雙人兩位，走同一條路；每位玩家的題目、計時與分數各自獨立（shared/eft-player.js）。

import { preloadEftAssets } from '../shared/eft-assets.js';
import { buildEftStats } from '../shared/eft-game-logic.js';
import { STAGE_COUNT, createEftPlayer } from '../shared/eft-player.js';

const MID_STAGE = 3;

/**
 * 載入素材後開局。學生是登入的那幾位（WebGameAuth.players()），順序和 sides 相同。
 * @param {{mode: 'single'|'double', sides: Array<{root: HTMLElement, keys: object}>}} options
 *   sides：每位玩家的畫面與按鍵。
 * @returns 每位玩家：shared/eft-player.js 的操作，加上 save(關卡)。
 */
export function createGame({ mode, sides }) {
    // 這一局的 submissionId：中場先送的第 3 關與打完的第 6 關共用，後端用較高關卡更新同一列。
    // 雙人兩位共用一個，後端用它和兩位學生推導 pair_id，把兩筆配成同一局（#196）。
    let playId = '';
    // 從第 4 關開始的一局沒有自己的第 3 關（那一列已在後端）。
    let firstStage = 1;

    const players = sides.map((side, index) => {
        const player = createEftPlayer({ ...side, onStageEnd: (stage) => onStageEnd(players[index], stage) });
        return { ...player, save: (stage) => save(player, index, stage) };
    });

    // 成績只算到那一關結束為止。同一關或更低的關卡已送過（或正在送）時，WebGameOutbox.submit 不另送，
    // 所以中場、離開、打完都直接呼叫。後端收下回 true。
    function save(player, index, stage) {
        const { grade, school, caseId, currentDay } = window.WebGameAuth.players()[index];
        const { startTime, endTime, ...stats } = player.checkpointStats(stage);
        return window.WebGameOutbox.submit({
            // 漂浮泡泡的成績與素材代號都是 EFT。
            lessonId: '1140908_EFT',
            data: {
                grade,
                school,
                caseId,
                currentDay,
                startTime,
                endTime,
                mode,
                submissionId: playId,
                stats: buildEftStats(stats),
                assets: player.assetsSnapshot(),
            },
        }, { player: index + 1 });
    }

    /** 每位玩家存自己到得了的檢查點：打完六關存第 6 關，過了中場存第 3 關。都存好才算成功。 */
    async function saveCheckpoints() {
        const saved = await Promise.all(players.map((player) => {
            const completed = player.completedStages();
            if (completed === STAGE_COUNT) return player.save(STAGE_COUNT);
            return completed >= MID_STAGE && firstStage <= MID_STAGE ? player.save(MID_STAGE) : true;
        }));
        return saved.every(Boolean);
    }

    const exit = () => window.saveAndExit(saveCheckpoints);

    const restartButtons = document.querySelectorAll('[data-action="restart"]');

    /** player 打完第 stage 關。兩人的題目長短不同，先打完的等另一位。 */
    function onStageEnd(player, stage) {
        const everyoneDone = players.every((other) => other.completedStages() === stage);
        if (stage === STAGE_COUNT) {
            // 先看結果、送自己的成績；都打完才開放「再玩一次」，免得把還在玩的搭檔一起重設。
            player.finish();
            void player.save(STAGE_COUNT);
            restartButtons.forEach((button) => { button.disabled = !everyoneDone; });
            if (mode === 'single') restartButtons[0].focus();
            return;
        }
        // 到中場就先送自己的第 3 關，之後直接關掉頁面也保得住前三關。
        if (stage === MID_STAGE) void player.save(MID_STAGE);
        if (everyoneDone) void nextStage(stage);
        else player.setFeedback(`第 ${stage} 關已結束，等待另一位玩家`);
    }

    async function nextStage(stage) {
        if (stage === MID_STAGE) await window.showMidBreak(exit);
        else await window.showStageClear(stage);
        players.forEach((player) => player.beginStage(stage + 1));
    }

    function startSession(stage = 1) {
        firstStage = stage;
        playId = window.WebGameApi.newSubmissionId();
        players.forEach((player) => player.startGame(stage));
    }

    document.getElementById('leave-btn').addEventListener('click', async () => {
        if (await window.confirmLeave()) await exit();
    });
    // 結果畫面的「返回」不必再問。
    document.querySelector('[data-action="lobby"]')?.addEventListener('click', exit);
    restartButtons.forEach((button) => button.addEventListener('click', async () => {
        await window.saveBeforeReplay(saveCheckpoints);
        startSession();
    }));
    // 還沒打完六關就關掉頁面時，先跳瀏覽器的離開詢問。
    window.guardUnload(() => players.some((player) => !['intro', 'finished'].includes(player.getState().phase)));

    // 圖全部載完才同時開始第一題。查這個課次的成績同時進行；每位都只完成前半才從第 4 關開始，
    // 查不到或超過 5 秒都從第 1 關開始。
    const slots = players.map((_, index) => index + 1);
    Promise.all([
        preloadEftAssets(slots, ['assets/background.webp']),
        window.WebGameSecondHalf.startStage('EFT', { mode, slots }),
    ]).then(([reports, startStage]) => {
        players.forEach((player, index) => player.setArrowAssets(reports[index]));
        startSession(startStage);
    }).catch((error) => {
        // 載入畫面已改成錯誤訊息與「重新載入」，這裡不開局。
        console.error('漂浮泡泡沒有開局：', error);
    });

    return players;
}
