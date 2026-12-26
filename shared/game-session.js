// 一局遊戲的起點、成績信封、存檔點與離開，五款遊戲共用。規則見 shared/README.md「中場、離開與後半」。
//   const session = WebGameSession.create({ gameId, lessonId, mode, completedStages, result });
//   session.begin(await session.startStage());   // 查起始關和載入素材同時進行，都好了才開局
//   void session.save(index, MID_STAGE);          // 到中場先送第 3 關
//   await session.intermission(stage);            // 過關畫面或中場休息
//   離開鈕 → session.leave()；結果畫面的返回 → session.exit()；再玩一次 → session.saveBeforeReplay() 之後 begin()
(function (global) {
  const STAGE_COUNT = 6;
  const MID_STAGE = 3;
  const REPORT_TIMEOUT_MS = 5000;

  /**
   * 同一個課次、同遊戲、同模式的紀錄裡有 stage 3，而且沒有 stage 4 以上。
   * 沒有 stage 的紀錄和選遊戲頁一樣當成已完成（progressFromRecord 算 100%）。
   * 課次是登入時填的「第幾天」（currentDay），不是日曆日期：隔天用同一個課次登入，照樣從第 4 關補完。
   */
  function onlyFirstHalf(records, gameId, day, mode) {
    let firstHalf = false;
    for (const record of records) {
      if (record.gameType !== gameId) continue;
      if (Number(record.currentDay) !== Number(day) || record.mode !== mode) continue;
      const stage = record.stats ? Number(record.stats.stage) : NaN;
      if (!Number.isFinite(stage) || stage > MID_STAGE) return false;
      if (stage === MID_STAGE) firstHalf = true;
    }
    return firstHalf;
  }

  /** 這位玩家在後端的成績是不是只完成前半。看後端，換裝置也成立；查不到都當成不是。 */
  async function playerOnlyFirstHalf(player, gameId, mode) {
    if (!player) return false;
    try {
      return onlyFirstHalf(await global.WebGameApi.fetchRecords(player), gameId, player.currentDay, mode);
    } catch {
      return false;
    }
  }

  /** 各關正確率 → "1,0.6667,0"。沒玩的關卡（後半那一局的第 1～3 關）是空位，略過。 */
  const accuracyText = (values) => values.filter((value) => value !== undefined)
    .map((value) => Number(value.toFixed(4))).join(',');

  /** { correct: 5, levelAccuracy: [1, …] } → 後端的格式 [{ apiname: 'DAT_correct', value: 5 }, …]。 */
  const statEntries = (gameId, stats) => Object.entries(stats).map(([name, value]) => ({
    apiname: `${gameId}_${name}`, value: Array.isArray(value) ? accuracyText(value) : value,
  }));

  /**
   * 學生是登入的那幾位（WebGameAuth.players()）：單人 1 位、雙人 2 位，index 從 0 起算。
   * @param {object} options
   * @param {string} options.gameId 後端的 gameType（DAT、EFT、TGame、IM、DCCS）。
   * @param {string} options.lessonId 成績的 lessonId。
   * @param {'single'|'double'} options.mode
   * @param {(index: number) => number} options.completedStages 那位玩家這一局打完了幾關。
   * @param {(index: number) => boolean} [options.finished] 那位玩家這一局結束了沒；沒給就是打完第 6 關。
   *   賽道攔截時間到就結束，結束在哪一關就存哪一關。
   * @param {(index: number, stage: number) => object} options.result
   *   那位玩家到第 stage 關結束為止的成績：startTime、endTime、stats（{ 欄位: 值 }，levelAccuracy 是各關正確率的陣列），
   *   動物追擊令與漂浮泡泡另有 assets。
   */
  function create({ gameId, lessonId, mode, completedStages, finished, result }) {
    const indexes = mode === 'double' ? [0, 1] : [0];
    // 這一局的 submissionId：中場先送的第 3 關與打完的第 6 關共用，後端用較高關卡更新同一列。
    // 雙人兩位共用一個，後端用它和兩位學生推導 pair_id，把兩筆配成同一局（#196）。
    let submissionId = '';
    // 從第 4 關開始的一局沒有自己的第 3 關（那一列已在後端）。
    let firstStage = 1;

    /**
     * 這一局從第幾關開始：每位玩家在這個課次都只完成前半才回 4，否則回 1。不會 reject。
     * 先等這台電腦的待送成績補送完（WebGameOutbox.settled，#150），之後查報表超過 5 秒沒結果也回 1，
     * 不讓學生卡在載入畫面。逾時用不受遊戲暫停影響的計時器。
     */
    async function startStage() {
      await global.WebGameOutbox.settled();
      const players = global.WebGameAuth.players();
      const checks = Promise.all(indexes.map((index) => playerOnlyFirstHalf(players[index], gameId, mode)))
        .then((results) => (results.every(Boolean) ? MID_STAGE + 1 : 1));
      return global.WebGameTimers.within(checks, REPORT_TIMEOUT_MS, 1);
    }

    /** 開新的一局，從第 stage 關開始。產生 submissionId 時會在背景替每位學生拿這一局的成績票（shared/api.js，#147）。 */
    function begin(stage = 1) {
      firstStage = stage;
      submissionId = global.WebGameApi.newSubmissionId();
    }

    /**
     * 送出那位玩家到第 stage 關為止的成績，後端收下回 true。同一關或更低的關卡已送過（或正在送）時，
     * WebGameOutbox.submit 不另送，所以中場、離開、打完都直接呼叫。
     */
    function save(index, stage) {
      const { grade, school, caseId, currentDay } = global.WebGameAuth.players()[index];
      const { stats, ...rest } = result(index, stage);
      return global.WebGameOutbox.submit({
        lessonId,
        data: { grade, school, caseId, currentDay, mode, submissionId, ...rest, stats: statEntries(gameId, stats) },
      }, { player: index + 1 });
    }

    /** 每位玩家都送第 stage 關，都存好才回 true。 */
    const saveAll = async (stage) => (await Promise.all(indexes.map((index) => save(index, stage)))).every(Boolean);

    /** 那位玩家現在離開要存到哪一關；沒有要存的是 0。 */
    function checkpoint(index) {
      const completed = completedStages(index);
      if (finished ? finished(index) : completed === STAGE_COUNT) return completed;
      return completed >= MID_STAGE && firstStage <= MID_STAGE ? MID_STAGE : 0;
    }

    /** 每位玩家存自己到得了的存檔點：結束了存最後一關，過了中場存第 3 關。都存好（或沒有要存的）才回 true。 */
    async function saveCheckpoints() {
      const saved = await Promise.all(indexes.map((index) => {
        const stage = checkpoint(index);
        return stage ? save(index, stage) : true;
      }));
      return saved.every(Boolean);
    }

    /** 先存好存檔點再回選遊戲頁。中場的「返回遊戲大廳」與結果畫面的「返回」不必再問，直接用它。 */
    const exit = () => global.saveAndExit(saveCheckpoints);

    return {
      get firstStage() { return firstStage; },
      startStage,
      begin,
      save,
      saveAll,
      saveCheckpoints,
      exit,
      /** 離開鈕：先在頁面內問，確定才存檔離開；取消什麼都不送，遊戲照常繼續。 */
      async leave() {
        if (await global.confirmLeave()) await exit();
      },
      /** 「再玩一次」之前先把上一局存好。 */
      saveBeforeReplay: () => global.saveBeforeReplay(saveCheckpoints),
      /** 第 stage 關與下一關之間：第 3 關後是中場休息，其他關是過關畫面。按「繼續」後 resolve。 */
      intermission: (stage) => (stage === MID_STAGE ? global.showMidBreak(exit) : global.showStageClear(stage)),
    };
  }

  global.WebGameSession = { STAGE_COUNT, MID_STAGE, create };
})(window);
