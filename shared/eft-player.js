// 漂浮泡泡的一位玩家：出題、記憶、作答、計時與計分。單人一個，雙人兩個；
// 什麼時候換關、存檔與離開由 EFT/eft.js 決定。

import {
    createQuestion,
    getExpectedDirection,
    randomDirection,
    shuffleCopy,
} from './eft-game-logic.js';
import {
    ASSET_EMPTY_BUBBLE,
    ASSET_OPPOSITE_HINT,
    ASSET_TARGET_BUBBLE,
    DEFAULT_ARROW_STYLE,
    arrowAt,
} from './eft-assets.js';
// 定義 window.WebGameAssetsUsed：記下每局看到的箭頭，隨成績送出（#154）。
import './assets-used.js';

// 每關 60 秒，時間內持續出題。單題 10 秒未作答時，計為錯誤並換題。
export const STAGE_COUNT = 6;
const STAGE_MS = 60_000;
const ANSWER_LIMIT_MS = 10_000;
const FEEDBACK_MS = 1100;
const TARGET_MS = 1000;
// 連續答對這麼多題，箭頭升一階。
const STREAK_TO_UPGRADE = 5;
const POSITIONS = [{ x: 10, y: 36 }, { x: 40, y: 3 }, { x: 72, y: 43 }];

/**
 * @param {{root: HTMLElement, keys?: Record<string, 'left'|'right'>, onStageEnd: (stage: number) => void}} options
 *   root：這位玩家的畫面，元素用 data-ui 標名稱。keys：event.code → 作答方向。
 *   onStageEnd：一關的時間到了；接著要呼叫 beginStage() 或 finish()。
 */
export function createEftPlayer({ root, keys = {}, onStageEnd }) {
    // 畫面上的元素整局不換，查過一次就留著。
    const elements = new Map();
    function ui(name) {
        if (!elements.has(name)) elements.set(name, root.querySelector(`[data-ui="${name}"]`));
        return elements.get(name);
    }
    const progressBar = root.querySelector('[role="progressbar"]');
    const buttons = [...root.querySelectorAll('[data-direction]')];
    const panel = root.querySelector('.answer-panel');
    const assets = window.WebGameAssetsUsed.createTracker();
    const now = () => window.WebGameRuntime.now();

    // intro → memory → answer → feedback（或 time_up）→ … → stage_over → … → finished
    let phase = 'intro';
    let question = null;
    let timer = 0;
    let clockId = 0;
    let answerStartedAt = 0;
    // 這一題出現後跳過離開詢問：學生可能不計時地看過題目，不算反應時間。
    let seenUntimed = false;
    window.addEventListener('webgame:leave-prompt', () => { seenUntimed = true; });

    // 整局的成績：index 是已作答的題數。
    let startedAt = 0;
    let index = 0;
    let score = 0;
    let reactionSamples = [];
    let levelAccuracies = [];
    // 每關結束時的成績快照；中途離開送檢查點時用，避免混入後面關卡的資料。
    let stageSnapshots = [];

    let stage = 1;
    let stageStartedAt = 0;
    let stageOutcomes = [];

    let shownHeight = '';
    let shownClock = '';

    let arrows = [...DEFAULT_ARROW_STYLE];
    let arrowStyleIndex = 0;
    let streak = 0;

    function setFeedback(message) {
        ui('feedback').textContent = message;
    }

    function setEnabled(enabled) {
        buttons.forEach((button) => { button.disabled = !enabled; });
    }

    function stageRemaining() {
        return STAGE_MS - (now() - stageStartedAt);
    }

    function updateProgress() {
        const remaining = Math.max(0, stageRemaining());
        const percent = (stage - remaining / STAGE_MS) / STAGE_COUNT * 100;
        // 每 0.2 秒呼叫一次，看得出變化才寫：進度條用 transform 縮放，不必重新排版。
        const height = (percent / 100).toFixed(3);
        if (height !== shownHeight) {
            shownHeight = height;
            ui('progress-fill').style.transform = `scaleY(${height})`;
            progressBar.setAttribute('aria-valuenow', Math.round(percent));
        }
        const seconds = Math.ceil(remaining / 1000);
        const clock = `${stage}-${seconds}`;
        if (clock !== shownClock) {
            shownClock = clock;
            ui('level').textContent = `${stage} / ${STAGE_COUNT}`;
            ui('remaining').textContent = `${seconds} 秒`;
        }
    }

    function drawBubble(position, layers, label) {
        const bubble = document.createElement('div');
        bubble.className = 'bubble';
        bubble.style.left = `${position.x}%`;
        bubble.style.top = `${position.y}%`;
        bubble.setAttribute('role', 'img');
        bubble.setAttribute('aria-label', label);
        layers.forEach(({ src, flip = false }) => {
            const image = document.createElement('img');
            image.src = src;
            image.alt = '';
            image.draggable = false;
            if (flip) image.style.transform = 'scaleX(-1)';
            bubble.append(image);
        });
        ui('bubble-field').append(bubble);
    }

    // positions 的第一個是目標泡泡，記憶與作答時位置相同。
    function drawMemoryBubbles(positions) {
        ui('bubble-field').replaceChildren();
        positions.forEach((position, order) => {
            if (order === 0) drawBubble(position, [{ src: ASSET_TARGET_BUBBLE }], '黃色目標泡泡');
            else drawBubble(position, [{ src: ASSET_EMPTY_BUBBLE }], '空泡泡');
        });
    }

    function drawAnswerBubbles(positions) {
        ui('bubble-field').replaceChildren();
        const arrow = arrowAt(arrows, arrowStyleIndex);
        assets.markShown(arrow);
        positions.forEach((position, order) => {
            const direction = order === 0 ? question.direction : randomDirection();
            // 箭頭圖預設朝左。
            const layers = [{ src: ASSET_EMPTY_BUBBLE }, { src: arrow, flip: direction === 'right' }];
            if (question.opposite) layers.push({ src: ASSET_OPPOSITE_HINT });
            drawBubble(position, layers, `泡泡：${question.opposite ? '紅色虛線，' : ''}箭頭向${direction === 'left' ? '左' : '右'}`);
        });
    }

    function ask() {
        if (stageRemaining() <= 0) {
            endStage();
            return;
        }
        phase = 'memory';
        seenUntimed = false;
        question = createQuestion();
        delete panel.dataset.result;
        setFeedback('記住黃色泡泡的位置');
        updateProgress();
        const positions = shuffleCopy(POSITIONS);
        drawMemoryBubbles(positions);
        untilStageEnd(TARGET_MS, () => {
            drawAnswerBubbles(positions);
            phase = 'answer';
            answerStartedAt = now();
            setFeedback('回答剛才位置的泡泡');
            setEnabled(true);
            untilStageEnd(ANSWER_LIMIT_MS, () => {
                settle(false, '10 秒未作答，這題算錯');
            });
        });
    }

    /** ms 之後執行 next；本關剩下的時間不夠時，到時提示時間到並結束本關，這題不記錄。 */
    function untilStageEnd(ms, next) {
        const remaining = Math.max(0, stageRemaining());
        timer = setTimeout(remaining < ms ? timeUp : next, Math.min(ms, remaining));
    }

    // 提示「時間到」而不是「答錯」，停留一下讓學生看到後再結束本關。
    // 這一關的作答到此為止：先記下正確率，停留的這一下按離開也存得到這一關。
    function timeUp() {
        phase = 'time_up';
        recordAccuracy();
        setEnabled(false);
        setFeedback('時間到！停止作答');
        timer = setTimeout(endStage, FEEDBACK_MS);
    }

    /** 記錄這題的對錯，顯示 message，停一下再出下一題。 */
    function settle(correct, message) {
        phase = 'feedback';
        clearTimeout(timer);
        setEnabled(false);
        if (!seenUntimed) reactionSamples.push(Math.max(0, now() - answerStartedAt));
        stageOutcomes.push(correct);
        index += 1;
        if (correct) {
            score += 1;
            streak += 1;
            if (streak === STREAK_TO_UPGRADE) {
                arrowStyleIndex = Math.min(arrowStyleIndex + 1, arrows.length - 1);
                streak = 0;
            }
        } else {
            streak = 0;
            arrowStyleIndex = Math.max(arrowStyleIndex - 1, 0);
        }
        panel.dataset.result = correct ? 'correct' : 'wrong';
        window.WebGameAudio?.[correct ? 'playCorrect' : 'playWrong']();
        ui('score').textContent = `${score} 分`;
        setFeedback(message);
        updateProgress();
        timer = setTimeout(ask, FEEDBACK_MS);
    }

    // 遊戲暫停時（例如確定離開、成績還在送）不收作答，免得存檔期間分數還在變。
    const canAnswer = () => phase === 'answer' && !window.WebGameRuntime.paused;

    function answer(direction) {
        if (!canAnswer()) return;
        const expected = getExpectedDirection(question);
        if (direction === expected) settle(true, '答對了！＋1 分');
        else settle(false, `${question.opposite ? '虛線要反向！' : '再加油！'}應選${expected === 'left' ? '左 ←' : '右 →'}`);
    }

    // 按下就作答，和鍵盤（keydown）同一個時機：等放開（click）才算的話，觸控與滑鼠的反應時間會多出按住的那一段，
    // 雙人同時按時第二根手指也不會有 click。不是指標按出來的 click（輔助工具，detail 是 0）照常作答。
    buttons.forEach((button) => {
        button.addEventListener('pointerdown', (event) => { if (event.button === 0) answer(button.dataset.direction); });
        button.addEventListener('click', (event) => { if (event.detail === 0) answer(button.dataset.direction); });
    });
    document.addEventListener('keydown', (event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
        if (!keys[event.code] || !canAnswer()) return;
        event.preventDefault();
        if (!event.repeat) answer(keys[event.code]);
    });

    function recordAccuracy() {
        const hits = stageOutcomes.filter(Boolean).length;
        levelAccuracies[stage - 1] = stageOutcomes.length ? hits / stageOutcomes.length : 0;
    }

    function endStage() {
        phase = 'stage_over';
        clearInterval(clockId);
        recordAccuracy();
        stageSnapshots[stage] = takeSnapshot();
        onStageEnd(stage);
    }

    function beginStage(nextStage) {
        clearTimeout(timer);
        clearInterval(clockId);
        stage = nextStage;
        stageOutcomes = [];
        stageStartedAt = now();
        clockId = setInterval(updateProgress, 200);
        ask();
    }

    // 結果畫面開著時，後面的作答按鈕不能用 Tab 選到。
    function showResults(shown) {
        const results = ui('results');
        results.hidden = !shown;
        for (const other of results.parentElement.children) other.inert = shown && other !== results;
    }

    /** 開新的一局。startStage 是起始關；同一個課次已完成前半時從第 4 關開始，統計只算後半。 */
    function startGame(startStage = 1) {
        startedAt = now();
        index = 0;
        score = 0;
        reactionSamples = [];
        levelAccuracies = [];
        stageSnapshots = [];
        arrowStyleIndex = 0;
        streak = 0;
        assets.startRound();
        setEnabled(false);
        ui('score').textContent = '0 分';
        showResults(false);
        beginStage(startStage);
    }

    /** 打完最後一關：顯示結果。 */
    function finish() {
        phase = 'finished';
        clearTimeout(timer);
        clearInterval(clockId);
        ui('final-score').textContent = `${score} / ${index} 分`;
        ui('accuracy').textContent = `答對 ${score} 題・正確率 ${Math.round(score / Math.max(index, 1) * 100)}%`;
        showResults(true);
        window.WebGameAudio?.playComplete();
    }

    function takeSnapshot() {
        return {
            index,
            score,
            reactionSamples: [...reactionSamples],
            levelAccuracies: [...levelAccuracies],
            endedAt: now(),
        };
    }

    /**
     * 到第 stageCount 關為止的成績：stats 與這段的牆上時間 startTime、endTime。
     * 用那一關結束時的快照：第 4、5 關中途離開送第 3 關時，不混入後面的題目與時間，
     * endTime − startTime 也等於 duration。那一關還沒結束就算到現在。
     */
    function checkpointStats(stageCount) {
        const snapshot = stageSnapshots[stageCount] ?? takeSnapshot();
        const samples = snapshot.reactionSamples;
        const { toWallTime } = window.WebGameRuntime;
        const stats = {
            correct: snapshot.score,
            wrong: snapshot.index - snapshot.score,
            accuracy: snapshot.score / Math.max(snapshot.index, 1),
            duration: snapshot.endedAt - startedAt,
            stage: stageCount,
            levelAccuracy: snapshot.levelAccuracies.slice(0, stageCount),
            // 沒有任何作答記錄時是 null（而不是 0），讓老師後台顯示「—」而非「0.0秒」。
            avgReactionMs: samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : null,
            questionCount: snapshot.index,
        };
        return { startTime: toWallTime(startedAt), endTime: toWallTime(snapshot.endedAt), stats };
    }

    return {
        answer,
        /** 這一局看到的箭頭與改用內建的原因，成績的 data.assets（#154）。 */
        assetsSnapshot: () => assets.snapshot(),
        beginStage,
        checkpointStats,
        /** 已打完的最後一關：時間到就算，還在顯示「時間到」也是。 */
        completedStages: () => (['time_up', 'stage_over', 'finished'].includes(phase) ? stage : stage - 1),
        finish,
        getState: () => ({
            phase, question, stage, index, score, reactionSamples, levelAccuracies, arrowStyleIndex,
        }),
        /** 換箭頭（preloadEftAssets 的結果）；fallback、failed 記進這位玩家的素材紀錄。 */
        setArrowAssets({ arrows: loaded, fallback = null, failed = [] }) {
            arrows = loaded;
            assets.setFallback(fallback);
            failed.forEach((src) => assets.markFailed(src));
        },
        setFeedback,
        startGame,
    };
}
