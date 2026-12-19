import {
    createQuestion,
    getArrowAssetPath,
    getExpectedDirection,
    levelAccuracyText,
    shuffleCopy,
} from './eft-game-logic.js';
import {
    ASSET_EMPTY_BUBBLE,
    ASSET_OPPOSITE_HINT,
    ASSET_TARGET_BUBBLE,
    DEFAULT_ARROW_STYLE,
    getArrowPlaceholderPath,
} from './eft-assets.js?v=2';
// 定義 globalThis.WebGameAssetsUsed：記下每局看到的箭頭，隨成績送出（#154）。
import './assets-used.js';

const STAGE_COUNT = 6;
const STAGE_MS = 60_000;
const ANSWER_LIMIT_MS = 10_000;
const FEEDBACK_MS = 1100;
const TARGET_MS = 1000;
const POSITIONS = [{ x: 10, y: 36 }, { x: 40, y: 3 }, { x: 72, y: 43 }];

export function createEftPlayer({
    root,
    getUi,
    keyBindings = {},
    onStageEnd,
    onFinished = () => {},
    onGameStart = () => {},
    onReset = () => {},
    focusRestart = false,
    random = Math.random,
}) {
    const buttons = [...root.querySelectorAll('[data-direction]')];
    const panel = root.querySelector('.answer-panel');
    let question = null, index = 0, score = 0, phase = 'intro', timer;
    let outcomes = [], reactionSamples = [], answerStartedAt = 0;
    let startTimeMs = 0;
    let stage = 1, stageQuestion = 0, stageStartedAt = 0, stageOutcomes = [], levelAccuracies = [];
    // 每關結束時的成績快照；中途離開送檢查點時用，避免混入後面關卡的資料。
    let stageSnapshots = [];
    let arrowAssets = [...DEFAULT_ARROW_STYLE];
    let arrowStyleIndex = 0, consecutiveCorrect = 0;
    let clockId = 0;
    const assetsTracker = globalThis.WebGameAssetsUsed.createTracker();

    function setEnabled(enabled) {
        buttons.forEach((button) => { button.disabled = !enabled; });
    }

    function stageRemaining() {
        return stageStartedAt ? STAGE_MS - (window.WebGameRuntime.now() - stageStartedAt) : STAGE_MS;
    }

    function updateProgress() {
        const used = stageStartedAt ? Math.min(STAGE_MS, window.WebGameRuntime.now() - stageStartedAt) : 0;
        const ratio = ((stage - 1) + used / STAGE_MS) / STAGE_COUNT;
        getUi('progress-fill').style.height = `${Math.min(100, ratio * 100)}%`;
        root.querySelector('[role="progressbar"]').setAttribute('aria-valuenow', index);
        const secondsLeft = Math.max(0, Math.ceil(stageRemaining() / 1000));
        getUi('round').textContent = `第 ${stageQuestion} 題・剩餘 ${secondsLeft} 秒（第 ${stage} / ${STAGE_COUNT} 關）`;
    }

    function startStageClock() {
        clearInterval(clockId);
        clockId = setInterval(() => {
            if (phase === 'break' || phase === 'stage_clear' || phase === 'finished') return;
            updateProgress();
        }, 200);
    }

    function stopStageClock() {
        clearInterval(clockId);
    }

    function makeQuestion() {
        return { ...createQuestion(random, arrowAssets.length), style: arrowStyleIndex };
    }

    // fallback、failed：resolveArrowAssetsWithReport 的報告，記進這位玩家的素材紀錄。
    function setArrowAssets(assets, { fallback = null, failed = [] } = {}) {
        arrowAssets = Array.isArray(assets) && assets.length ? [...assets] : [...DEFAULT_ARROW_STYLE];
        arrowStyleIndex = 0;
        consecutiveCorrect = 0;
        assetsTracker.setFallback(fallback);
        failed.forEach((src) => assetsTracker.markFailed(src));
    }

    function shuffle(items) {
        items.splice(0, items.length, ...shuffleCopy(items, random));
        return items;
    }

    function asset(style, direction, opposite) {
        return getArrowAssetPath(style, direction, opposite);
    }

    function createBubble(field, position, layers, label) {
        const bubble = document.createElement('div');
        bubble.className = 'bubble';
        bubble.style.left = `${position.x}%`;
        bubble.style.top = `${position.y}%`;
        bubble.setAttribute('role', 'img');
        bubble.setAttribute('aria-label', label);
        layers.forEach(({ src, zIndex, flipHorizontal = false }) => {
            const image = document.createElement('img');
            image.src = src;
            image.alt = '';
            image.draggable = false;
            image.setAttribute('aria-hidden', 'true');
            image.style.zIndex = zIndex;
            if (flipHorizontal) image.style.transform = 'scaleX(-1)';
            bubble.append(image);
        });
        field.append(bubble);
    }

    function renderMemoryBubbles(field, positions) {
        createBubble(field, positions[0], [
            { src: ASSET_TARGET_BUBBLE, zIndex: 0 },
        ], '黃色目標泡泡');
        for (let positionIndex = 1; positionIndex < positions.length; positionIndex++) {
            createBubble(field, positions[positionIndex], [
                { src: ASSET_EMPTY_BUBBLE, zIndex: 0 },
            ], '空泡泡');
        }
    }

    function renderAnswerBubbles(field, positions) {
        for (let positionIndex = 0; positionIndex < positions.length; positionIndex++) {
            const direction = positionIndex === 0 ? question.direction : pick(['left', 'right']);
            const style = arrowStyleIndex;
            const arrowSrc = getArrowPlaceholderPath(style, arrowAssets);
            assetsTracker.markShown(arrowSrc);
            const label = `泡泡：${question.opposite ? '紅色虛線，' : ''}箭頭向${direction === 'left' ? '左' : '右'}`;
            const layers = [
                { src: ASSET_EMPTY_BUBBLE, zIndex: 0 },
                {
                    src: arrowSrc,
                    zIndex: 1,
                    flipHorizontal: direction === 'right',
                },
            ];
            if (question.opposite) {
                layers.push({ src: ASSET_OPPOSITE_HINT, zIndex: 2 });
            }
            createBubble(field, positions[positionIndex], layers, label);
        }
    }

    function pick(items) {
        return items[Math.floor(random() * items.length)];
    }

    function beginAnswerPhase() {
        phase = 'answer';
        answerStartedAt = window.WebGameRuntime.now();
        getUi('feedback').textContent = '回答剛才位置的泡泡';
        setEnabled(true);
        const remaining = stageRemaining();
        // 本關剩不到 10 秒時，作答時間被關卡切斷；沒作答就提示時間到並結束本關，這題不記錄。
        const cutByStage = remaining < ANSWER_LIMIT_MS;
        const wait = Math.min(ANSWER_LIMIT_MS, Math.max(0, remaining));
        timer = setTimeout(() => {
            if (cutByStage) stopForStageTimeUp();
            else missQuestion('10 秒未作答，這題算錯');
        }, wait);
    }

    function renderQuestion() {
        clearTimeout(timer);
        if (stageRemaining() <= 0) {
            endStage();
            return;
        }
        phase = 'memory';
        setEnabled(false);
        delete panel.dataset.result;
        getUi('feedback').textContent = '記住黃色泡泡的位置';
        stageQuestion += 1;
        question = makeQuestion();
        updateProgress();
        const field = getUi('bubble-field');
        const positions = shuffleCopy(POSITIONS, random);
        field.replaceChildren();
        renderMemoryBubbles(field, positions);
        const memoryMs = Math.min(TARGET_MS, Math.max(0, stageRemaining()));
        // 剩不到記憶時間時，還沒進入作答本關就結束了；這題不記錄。
        const cutByStage = memoryMs < TARGET_MS;
        timer = setTimeout(() => {
            if (phase !== 'memory') return;
            if (cutByStage || stageRemaining() <= 0) {
                stopForStageTimeUp();
                return;
            }
            field.replaceChildren();
            renderAnswerBubbles(field, positions);
            beginAnswerPhase();
        }, memoryMs);
    }

    function beginStage(nextStage) {
        stage = nextStage;
        stageQuestion = 0;
        stageOutcomes = [];
        stageStartedAt = window.WebGameRuntime.now();
        startStageClock();
        renderQuestion();
    }

    function resetGame() {
        clearTimeout(timer);
        stopStageClock();
        question = null;
        index = 0;
        score = 0;
        phase = 'intro';
        outcomes = [];
        reactionSamples = [];
        answerStartedAt = 0;
        startTimeMs = 0;
        stage = 1;
        stageQuestion = 0;
        stageStartedAt = 0;
        stageOutcomes = [];
        levelAccuracies = [];
        stageSnapshots = [];
        arrowStyleIndex = 0;
        consecutiveCorrect = 0;
        assetsTracker.startRound();
        setEnabled(false);
        getUi('bubble-field').replaceChildren();
        delete panel.dataset.result;
        getUi('score').textContent = '0 分';
        getUi('feedback').textContent = '請看亮起的泡泡';
        getUi('results').hidden = true;
        updateProgress();
        onReset();
    }

    // startStage 是這一局的起始關；同一個課次已完成前半時從第 4 關開始，統計只算到後半。
    function startGame({ startStage } = {}) {
        resetGame();
        startTimeMs = window.WebGameRuntime.now();
        onGameStart(startTimeMs);
        beginStage(startStage || 1);
    }

    function recordOutcome(correct, reactionMs) {
        reactionSamples.push(reactionMs);
        outcomes.push(correct);
        stageOutcomes.push(correct);
        if (correct) {
            score++;
            consecutiveCorrect++;
            if (consecutiveCorrect === 5) {
                arrowStyleIndex = Math.min(arrowStyleIndex + 1, arrowAssets.length - 1);
                consecutiveCorrect = 0;
            }
        } else {
            consecutiveCorrect = 0;
            arrowStyleIndex = Math.max(arrowStyleIndex - 1, 0);
        }
        index++;
        getUi('score').textContent = `${score} 分`;
        updateProgress();
    }

    function continueAfterFeedback() {
        if (stageRemaining() <= 0) endStage();
        else renderQuestion();
    }

    function missQuestion(message) {
        if (phase !== 'answer' && phase !== 'memory') return;
        const reactionMs = phase === 'answer' ? Math.max(0, window.WebGameRuntime.now() - answerStartedAt) : 0;
        phase = 'feedback';
        setEnabled(false);
        clearTimeout(timer);
        recordOutcome(false, reactionMs);
        panel.dataset.result = 'wrong';
        window.WebGameAudio?.playWrong();
        getUi('feedback').textContent = message;
        timer = setTimeout(continueAfterFeedback, FEEDBACK_MS);
    }

    // 本關時間到時這題還沒作答完：提示「時間到」而不是「答錯」，不記錄也不扣分，
    // 停留一下讓學生看到提示後再結束本關。
    function stopForStageTimeUp() {
        phase = 'time_up';
        setEnabled(false);
        clearTimeout(timer);
        delete panel.dataset.result;
        getUi('feedback').textContent = '時間到！停止作答';
        timer = setTimeout(endStage, FEEDBACK_MS);
    }

    function finishGame() {
        phase = 'finished';
        stopStageClock();
        const total = Math.max(index, 1);
        getUi('final-score').textContent = `${score} / ${index} 分`;
        getUi('accuracy').textContent = `答對 ${score} 題・正確率 ${Math.round(score / total * 100)}%`;
        getUi('results').hidden = false;
        window.WebGameAudio?.playComplete();
        if (focusRestart) getUi('restart').focus();
        onFinished(getState());
    }

    function endStage() {
        if (phase === 'break' || phase === 'stage_clear' || phase === 'finished') return;
        stopStageClock();
        clearTimeout(timer);
        setEnabled(false);
        const hits = stageOutcomes.filter(Boolean).length;
        levelAccuracies[stage - 1] = stageOutcomes.length ? hits / stageOutcomes.length : 0;
        stageSnapshots[stage] = takeSnapshot();
        const finished = stage;
        if (onStageEnd) {
            onStageEnd({
                stage: finished,
                setPhase: (nextPhase) => { phase = nextPhase; },
                setFeedback: (message) => { getUi('feedback').textContent = message; },
                resume: () => beginStage(finished + 1),
                finish: finishGame,
            });
            return;
        }
        finishGame();
    }

    // 遊戲暫停時（例如確定離開、成績還在送）不收作答，免得存檔期間分數還在變。
    function inputPaused() {
        return Boolean(window.WebGameRuntime && window.WebGameRuntime.paused);
    }

    function answer(direction) {
        if (phase !== 'answer' || inputPaused()) return;
        phase = 'feedback';
        setEnabled(false);
        clearTimeout(timer);
        const expected = getExpectedDirection(question);
        const correct = direction === expected;
        recordOutcome(correct, Math.max(0, window.WebGameRuntime.now() - answerStartedAt));
        panel.dataset.result = correct ? 'correct' : 'wrong';
        window.WebGameAudio?.[correct ? 'playCorrect' : 'playWrong']();
        const message = correct
            ? '答對了！＋1 分'
            : `${question.opposite ? '虛線要反向！' : '再加油！'}應選${expected === 'left' ? '左 ←' : '右 →'}`;
        getUi('feedback').textContent = message;
        timer = setTimeout(continueAfterFeedback, FEEDBACK_MS);
    }

    buttons.forEach((button) => button.addEventListener('click', () => answer(button.dataset.direction)));
    document.addEventListener('keydown', (event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
        if (phase === 'answer' && keyBindings[event.code] && !inputPaused()) {
            event.preventDefault();
            if (!event.repeat) answer(keyBindings[event.code]);
        }
    });

    function getState() {
        return {
            question,
            index,
            score,
            phase,
            reactionSamples: [...reactionSamples],
            answerStartedAt,
            startTimeMs,
            stage,
            stageQuestion,
            stageStartedAt,
            stageOutcomes: [...stageOutcomes],
            levelAccuracies: [...levelAccuracies],
            arrowStyleIndex,
            consecutiveCorrect,
        };
    }

    function takeSnapshot() {
        return {
            index,
            score,
            reactionSamples: [...reactionSamples],
            levelAccuracies: [...levelAccuracies],
            endedAt: window.WebGameRuntime.now(),
        };
    }

    // 送成績用的欄位（buildEftStats 的輸入）。有該關結束快照就用快照，
    // 例如第 4、5 關中途離開送第 3 關檢查點時，只算到第 3 關結束為止。
    // endTime 是牆上時間：有快照時是該關結束當下（endTime − startTime 才會等於 duration），
    // 沒有快照（該關還沒結束）時是現在。
    function checkpointStats(stageCount) {
        const stageSnapshot = stageSnapshots[stageCount];
        const snapshot = stageSnapshot || takeSnapshot();
        const total = Math.max(snapshot.index, 1);
        const samples = snapshot.reactionSamples;
        return {
            score: snapshot.score,
            // 一題都沒作答時錯題是 0，不能用 total（最少為 1）去減。
            wrong: Math.max(snapshot.index - snapshot.score, 0),
            accuracy: snapshot.score / total,
            duration: snapshot.endedAt - startTimeMs,
            stage: stageCount,
            levelAccuracy: levelAccuracyText(snapshot.levelAccuracies, stageCount),
            // 沒有任何作答記錄時是 null（而不是 0），讓老師後台顯示「—」而非「0.0秒」。
            avgReactionMs: samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : null,
            questionCount: snapshot.index,
            endTime: stageSnapshot ? window.WebGameRuntime.toWallTime(stageSnapshot.endedAt) : Date.now(),
        };
    }

    function completedStages() {
        if (phase === 'finished' || phase === 'break' || phase === 'stage_clear') return stage;
        return Math.max(0, stage - 1);
    }

    return {
        answer,
        asset,
        // 這一局看到的箭頭與改用內建的原因，成績的 data.assets（#154）。
        assetsSnapshot: () => assetsTracker.snapshot(),
        beginStage,
        checkpointStats,
        completedStages,
        continueAfterFeedback,
        endStage,
        finishGame,
        getState,
        levelAccuracyText: (stageCount) => levelAccuracyText(levelAccuracies, stageCount),
        makeQuestion,
        missQuestion,
        recordOutcome,
        renderQuestion,
        resetGame,
        setArrowAssets,
        setEnabled,
        setPhase: (nextPhase) => { phase = nextPhase; },
        shuffle,
        stageRemaining,
        startGame,
        startStageClock,
        stopStageClock,
        updateProgress,
    };
}