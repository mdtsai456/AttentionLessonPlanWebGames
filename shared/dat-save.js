// 單一場次的成績送出與畫面狀態。斷線時，後端可能已完成寫入，因此不可自動重送。
// 同一局（一個 saver）的每筆成績共用一個 submissionId：中場的第 3 關與打完的第 6 關是同一場，
// 後端收到同一場、關卡較高的成績時更新那一列，報表裡一局只有一列。重送沿用同一個 body。
// 後端依學生身分與 submissionId 決定場次編號。重複收到同一筆時，回傳同一個 sessionId。
(function () {
  const messages = {
    idle: '',
    saving: '儲存中…',
    saved: '成績已儲存',
    failed: '成績儲存失敗，請重試',
    // 後端明確拒絕（422 等）：重試也不會成功，成績已由 WebGameOutbox 留在這台電腦。
    rejected: '系統沒有收下這筆成績，請告訴老師',
    unknown: '存檔結果未確認，請先確認紀錄，避免重複送出',
    // 有 submissionId：重送不會多一筆
    unknownRetryable: '存檔結果未確認，請按重試（不會重複記錄）',
  };

  // 有 submissionId 才能安全重送結果不明的成績；沒有 WebGameApi.uuid 時維持舊行為（不重送）。
  function withSubmissionId(payload, submissionId) {
    if (!submissionId || !payload?.data || typeof payload.data !== 'object') return { body: payload, submissionId: null };
    return { body: { ...payload, data: { ...payload.data, submissionId } }, submissionId };
  }

  // 被後端明確拒絕（record.rejected）的不重送：同一筆送幾次都會被拒。
  function resendable(record) {
    if (record.rejected) return false;
    return record.status === 'failed' || (record.status === 'unknown' && Boolean(record.submissionId));
  }

  // 沒有要等、也沒有要重送的：已存好，或被後端明確拒絕（成績已由 WebGameOutbox 留在這台電腦）。
  // 這兩種都放行離開、回大廳與再玩一次；被拒的不放行的話，學生只能關掉分頁。
  function settled(record) {
    return record.status === 'saved' || Boolean(record.rejected);
  }

  // 確認離開後遊戲時鐘維持暫停，被包裝的 setTimeout 不會觸發；逾時改用原生計時器。
  function timers() {
    const runtime = window.WebGameRuntime;
    return runtime?.nativeSetTimeout
      ? { set: runtime.nativeSetTimeout, clear: runtime.nativeClearTimeout }
      : { set: setTimeout, clear: clearTimeout };
  }

  async function request(url, body, timeoutMs, player) {
    const controller = new AbortController();
    const clock = timers();
    let timer;
    const payload = JSON.parse(body);
    try {
      return await Promise.race([
        (async () => {
          // 經過 WebGameOutbox：送失敗或逾時就留在 localStorage，離開頁面後下次載入再補送。
          // 它回 true（後端收下了）或 false；被後端明確拒絕的看 rejectedByServer()。
          const outbox = window.WebGameOutbox;
          if (outbox?.submit) {
            if (await outbox.submit(payload, { url, player, signal: controller.signal })) return 'saved';
            return outbox.rejectedByServer?.() ? 'rejected' : 'failed';
          }
          const submit = window.WebGameApi?.submitSession;
          const response = submit
            ? await submit(payload, { url, player, signal: controller.signal })
            : await fetch(url, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body, signal: controller.signal,
            });
          if (!response.ok) {
            // 代理層可能在後端完成寫入後才回傳錯誤。
            if (response.status === 408 || response.status >= 502) return 'unknown';
            if (window.WebGameOutbox?.isPermanentRejection?.(response.status)) return 'rejected';
            return 'failed';
          }
          const data = await response.json();
          return data?.sessionId ? 'saved' : 'unknown';
        })(),
        new Promise((resolve) => {
          timer = clock.set(() => { resolve('unknown'); controller.abort(); }, timeoutMs);
        }),
      ]);
    } catch {
      return 'unknown';
    } finally {
      clock.clear(timer);
    }
  }

  // player：雙人時這個 saver 是第幾位（1 或 2），開局只替那位拿成績票；單人不傳。
  function create({ url, onChange = () => {}, timeoutMs = 10000, player }) {
    const records = new Map();
    // 這一局的 submissionId，saver 每局重建一次；同時在背景拿這一局的成績票（#147，見 shared/api.js）。
    const api = window.WebGameApi;
    const student = player ? window.WebGameAuth?.session?.bodies?.[player - 1] : undefined;
    const playId = (api?.newSubmissionId ? api.newSubmissionId(student) : api?.uuid?.()) || null;
    let latestStage = 0;
    let savedStage = 0;
    let status = 'idle';
    function publish(next) {
      status = next;
      const record = records.get(latestStage);
      const retryable = Boolean(record) && record.status === status && resendable(record);
      let message = status === 'unknown' && retryable ? messages.unknownRetryable : messages[status];
      if (status === 'failed' && record?.rejected) message = messages.rejected;
      onChange({ status, message, retryable });
    }
    function send(stage, record) {
      record.status = 'saving';
      publish('saving');
      record.pending = request(url, record.body, timeoutMs, record.player).then((outcome) => {
        // 被拒絕的狀態仍是 failed，只換訊息、不再重送（見 resendable、settled）。
        // 這一次照樣回 false：在離開流程中第一次被拒時先留在頁面，讓學生看到「請告訴老師」，再按一次才離開。
        record.rejected = outcome === 'rejected';
        const result = record.rejected ? 'failed' : outcome;
        record.status = result;
        record.pending = null;
        if (result === 'saved') savedStage = Math.max(savedStage, stage);
        if (stage === latestStage) publish(result);
        return result === 'saved';
      });
      return record.pending;
    }
    return {
      get status() { return status; },
      get savedStage() { return savedStage; },
      canRestart: () => {
        if (status === 'idle' || status === 'saved') return true;
        const record = records.get(latestStage);
        return status === 'failed' && Boolean(record) && !record.pending && settled(record);
      },
      get retryable() {
        const record = records.get(latestStage);
        return Boolean(record) && !record.pending && resendable(record);
      },
      // waited：排隊等過的那一筆。剛拿到結果（例如逾時）就不立刻再送一次，等玩家下一個動作。
      save(stage, payload, player, waited = null) {
        if (savedStage >= stage) return Promise.resolve(true);
        const existing = records.get(stage);
        if (existing?.pending) return existing.pending;
        // 序列化同局寫入，避免 checkpoint 與最終成績同時送出。
        const pending = [...records.values()].find((record) => record.pending);
        if (pending) return pending.pending.then(() => this.save(stage, payload, player, pending));
        // 這一關或更高關卡已經有紀錄（例如第 6 關最終成績）：不再送較低的檢查點，
        // 改處理最高那一筆。明確失敗或結果不明（有 submissionId）就用原本的 body 重送，
        // 成功即算完成；不能重送（沒有 submissionId 的未知結果）就維持那一筆的狀態。
        const [targetStage, target] = [...records.entries()].filter(([other]) => other >= stage)
          .sort(([a], [b]) => b - a)[0] || [];
        if (target) {
          latestStage = targetStage;
          if (settled(target)) return Promise.resolve(true);
          if (target !== waited && resendable(target)) return send(targetStage, target);
          publish(target.status);
          return Promise.resolve(false);
        }
        // 不同關卡是另一筆紀錄（同一局的 submissionId，後端以較高關卡更新同一列）：
        // 先前的中場紀錄結果不明時，最終成績仍照常送出，畫面改顯示最新這筆的狀態。
        latestStage = stage;
        const { body, submissionId } = withSubmissionId(payload, playId);
        const record = { body: JSON.stringify(body), submissionId, player, status: 'idle', pending: null };
        records.set(stage, record);
        return send(stage, record);
      },
      retry() {
        const record = records.get(latestStage);
        if (!record) return Promise.resolve(false);
        if (record.pending) return record.pending;
        return resendable(record) ? send(latestStage, record) : Promise.resolve(record.status === 'saved');
      },
    };
  }
  window.DatSave = { create };
})();
