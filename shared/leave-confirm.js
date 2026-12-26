// 遊戲內的離開確認。樣式在 ui.css。先問、確定後才存檔並離開；取消就什麼都不送，遊戲照常繼續：
//   if (await window.confirmLeave()) await window.saveAndExit(存檔);
// 以前是先存檔再跳出瀏覽器的離開詢問；瀏覽器不會告訴頁面使用者按了取消，
// 取消後已經送出的檢查點會跟之後打完的成績各留一筆。
(function () {
  let pending = null;
  // 已確認離開、正在導頁：不再跳瀏覽器的離開詢問。
  let leaving = false;

  /**
   * 離開詢問（遊戲內的確認框或瀏覽器的）開著時時鐘停住，但蓋不住題目，學生可以不計時地看題：
   * 通知遊戲，正在答的那一題不算反應時間（見 backend/docs/analysis-export.md）。
   */
  const notifyLeavePrompt = () => window.dispatchEvent(new Event('webgame:leave-prompt'));

  // 開著的對話框，後開的疊在上面：只有最上面那個管焦點與按鍵。
  const opened = [];

  /**
   * 蓋住整頁的對話框：stay、leave 兩個按鈕，焦點先放在 stay。開著時暫停遊戲時鐘並攔下按鍵。
   * 「無法繼續」（game-lock.js）也用它：會在作答中途自己跳出來的，focusDialog 把焦點放在對話框本身，
   * 正在按的作答鍵才不會按下按鈕。
   * reason 是暫停的原因：別處的 resume() 不會解除它，要恢復時也只解除自己的，
   * 例如視窗太小造成的暫停會維持。onEscape 有給時，按 Esc 會呼叫它。
   * 回傳 { text, stay, leave, close }；close() 只收起對話框，要不要恢復遊戲由呼叫端決定。
   */
  function openDialog({ reason, role, title, onEscape, focusDialog = false }) {
    window.WebGameRuntime?.pause(reason);
    const overlay = document.createElement('div');
    overlay.className = `veil webgame-leave-confirm webgame-${reason}`;
    overlay.innerHTML = `
      <div class="dialog" role="${role}" aria-modal="true" tabindex="-1"
           aria-labelledby="webgame-${reason}-title" aria-describedby="webgame-${reason}-text">
        <h2 id="webgame-${reason}-title"></h2>
        <p id="webgame-${reason}-text"></p>
        <div class="dialog-actions">
          <button type="button" class="btn webgame-leave-confirm__stay"></button>
          <button type="button" class="btn btn-quiet webgame-leave-confirm__leave"></button>
        </div>
      </div>`;
    overlay.querySelector('h2').textContent = title;
    const [stay, leave] = overlay.querySelectorAll('button');
    const firstFocus = focusDialog ? overlay.querySelector('.dialog') : stay;
    const onTop = () => opened.at(-1) === overlay;

    // 擷取階段攔下按鍵：方向鍵、空白鍵等不能傳到遊戲；按鈕本身的 Enter／空白鍵照常觸發。
    function onKeydown(event) {
      if (!onTop()) return;
      event.stopPropagation();
      if (event.key === 'Escape' && onEscape) {
        event.preventDefault();
        onEscape();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        (document.activeElement === stay ? leave : stay).focus();
      }
    }
    // 遊戲自己的畫面（例如關卡提示）可能在對話框開著時搶焦點；拉回對話框。
    function onFocusin(event) {
      if (onTop() && !overlay.contains(event.target)) firstFocus.focus();
    }
    window.addEventListener('keydown', onKeydown, true);
    document.addEventListener('focusin', onFocusin, true);
    document.body.appendChild(overlay);
    opened.push(overlay);
    firstFocus.focus();

    return {
      text: overlay.querySelector('p'),
      stay,
      leave,
      // 焦點隨按鈕一起消失、回到頁面本身，不還給「離開」按鈕：遊戲用空白鍵／Enter 作答，
      // 焦點留在按鈕上，下一次按鍵會又打開確認框。
      close() {
        window.removeEventListener('keydown', onKeydown, true);
        document.removeEventListener('focusin', onFocusin, true);
        opened.splice(opened.indexOf(overlay), 1);
        overlay.remove();
      },
    };
  }
  window.openGameDialog = openDialog;

  /**
   * 顯示確認框，回傳 Promise<boolean>：確定離開為 true，繼續遊戲／Esc 為 false。
   * labels 可換標題與按鈕文字，例如選遊戲頁的登出確認。
   * 取消才恢復遊戲。確定離開時維持暫停到導頁，存檔期間遊戲不會打完下一關又多送一筆
   * （存檔請求的逾時要用原生計時器 WebGameTimers）；流程中途放棄要呼叫 cancelLeave()。
   */
  window.confirmLeave = function (message = '離開後會回到選擇遊戲頁面。', labels = {}) {
    if (pending) return pending;
    const { title = '確定要離開嗎？', stayText = '繼續遊戲', leaveText = '離開' } = labels;
    pending = new Promise((resolve) => {
      const answer = (leaves) => {
        dialog.close();
        pending = null;
        if (!leaves) window.cancelLeave();
        resolve(leaves);
      };
      const dialog = openDialog({ reason: 'leave-confirm', role: 'dialog', title, onEscape: () => answer(false) });
      notifyLeavePrompt();
      dialog.text.textContent = message;
      dialog.stay.textContent = stayText;
      dialog.leave.textContent = leaveText;
      dialog.stay.addEventListener('click', () => answer(false));
      dialog.leave.addEventListener('click', () => answer(true));
    });
    return pending;
  };

  /** 確定離開後流程沒走完（例如存檔失敗、留在頁面）：解除離開確認的暫停，遊戲繼續。 */
  window.cancelLeave = function () {
    window.WebGameRuntime?.resume('leave-confirm');
  };

  /**
   * 離開（或再玩一次）前把成績存好：save() 回傳 Promise<boolean>，false 或 reject 算失敗。
   * 存好就回傳 true。失敗時顯示提示，可以「再試一次」，或先不等了（回傳 false）；
   * 不會無聲無息地丟掉成績，也不會卡在沒有按鈕的畫面。呼叫端拿到結果後照常導頁。
   * 送失敗的成績已由 WebGameOutbox 留在這台電腦（shared/score-outbox.js），同一位學生下次在這台電腦登入、載入頁面時補送
   * （換一台電腦不會；選遊戲頁會列出這台電腦上所有待補送的成績）：
   * 這時第二個按鈕是 queuedText（預設「先離開，之後補送」），提示也說明會補送。
   * 沒有留底（頁面沒載入 score-outbox.js，或 localStorage 不能用）才用 giveUpText，表示這次成績會放棄。
   * 後端明確拒絕（422 等重試也不會成功的 4xx，由 WebGameOutbox.rejectedByServer() 判斷）時不說網路不穩，
   * 改說系統沒有收下、請告訴老師；有留底時第二個按鈕用 rejectedText。
   * 拿不到這一局的成績票而沒送（WebGameOutbox.missingTicket()，#175）時也不說會補送：補送不拿票，
   * 背景補拿到票之前離開，之後補送一定被退回。請學生等網路恢復再試一次，第二個按鈕同樣用 rejectedText。
   */
  window.saveBeforeLeave = async function (save, { giveUpText = '不存了，離開', queuedText = '先離開，之後補送', rejectedText = '先離開' } = {}) {
    const attempt = async () => {
      window.WebGameOutbox?.resetFailures();
      try {
        return (await save()) !== false;
      } catch (error) {
        console.error('成績送出失敗：', error);
        return false;
      }
    };
    if (await attempt()) return true;

    const { text, stay: retry, leave: giveUp, close } = openDialog({
      reason: 'save-failed', role: 'alertdialog', title: '成績還沒存好',
    });
    text.setAttribute('aria-live', 'polite');
    retry.textContent = '再試一次';
    const FAILED = '可能是網路不穩。請按「再試一次」，還是不行的話請找老師。';
    const QUEUED = '可能是網路不穩。請按「再試一次」；還是不行的話，成績已經先留在這台電腦，下次在這台電腦登入時補送。';
    const REJECTED = '系統沒有收下這筆成績，再試一次也不會成功。請告訴老師。';
    const REJECTED_QUEUED = '系統沒有收下這筆成績，再試一次也不會成功。成績已經先留在這台電腦，請告訴老師。';
    const NO_TICKET = '可能是網路不穩。請等網路恢復後按「再試一次」；現在離開的話，這一局的成績可能存不進系統（成績會先留在這台電腦），請告訴老師。';
    // 每次嘗試後重新判斷：留底可能在重試時才成功，也可能一直不能用；失敗原因也可能不同。
    function showFailed() {
      const outbox = window.WebGameOutbox;
      // 這一次的成績有沒有留在這台電腦（不是這位學生有沒有任何待送，#187）。
      const queued = Boolean(outbox) && outbox.keptLocally();
      const rejected = Boolean(outbox) && outbox.rejectedByServer();
      if (rejected) {
        text.textContent = queued ? REJECTED_QUEUED : REJECTED;
        giveUp.textContent = queued ? rejectedText : giveUpText;
        return;
      }
      if (queued && outbox.missingTicket()) {
        text.textContent = NO_TICKET;
        giveUp.textContent = rejectedText;
        return;
      }
      text.textContent = queued ? QUEUED : FAILED;
      giveUp.textContent = queued ? queuedText : giveUpText;
    }
    showFailed();

    try {
      for (;;) {
        const again = await new Promise((resolve) => {
          retry.onclick = () => resolve(true);
          giveUp.onclick = () => resolve(false);
        });
        if (!again) return false;
        retry.disabled = giveUp.disabled = true;
        text.textContent = '成績儲存中，請稍等…';
        if (await attempt()) return true;
        showFailed();
        retry.disabled = giveUp.disabled = false;
        retry.focus();
      }
    } finally {
      close();
      window.WebGameRuntime?.resume('save-failed');
    }
  };

  /**
   * 「離開」（id 是 leave-btn）、「再玩一次」、「返回」（標 data-action）與關卡之間的按鈕（stage-clear.js）
   * 在 action 做完之前都不能再按，同一局不會同時存兩次、疊出兩個對話框。
   * 原本就停用的不動；做完恢復，從上一頁（bfcache）回來時按鈕還能用。
   */
  async function withActionsDisabled(action) {
    const buttons = [...document.querySelectorAll('#leave-btn, [data-action], .stage-prompt button')].filter((button) => !button.disabled);
    buttons.forEach((button) => { button.disabled = true; });
    try {
      await action();
    } finally {
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  /** 已決定離開遊戲：先把成績存好（saveBeforeLeave），再回選遊戲頁。 */
  window.saveAndExit = (save) => withActionsDisabled(async () => {
    await window.saveBeforeLeave(save);
    window.leaveTo('../Select/index.html');
  });

  /** 「再玩一次」之前：新的一局會換 submissionId，上一局的成績還沒存好就先存，失敗時提示，不直接丟掉。 */
  window.saveBeforeReplay = (save) => withActionsDisabled(() => window.saveBeforeLeave(save, {
    giveUpText: '不存了，再玩一次', queuedText: '之後補送，再玩一次', rejectedText: '先不管，再玩一次',
  }));

  // 確定離開後按上一頁回來（bfcache）時，不沿用離開流程的暫停，也恢復離開詢問。
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    leaving = false;
    window.cancelLeave();
  });

  /** 已確認要離開：直接導頁，不再跳出瀏覽器的離開詢問。 */
  window.leaveTo = function (url) {
    leaving = true;
    window.WebGameLock?.release();
    window.location.href = url;
  };

  /**
   * 遊戲進行中直接關掉分頁、重新整理或按上一頁時，先跳出瀏覽器的離開詢問，
   * 避免一不小心就丟掉這一局的成績。
   * isPlaying() 回傳 true 才問。透過 leaveTo 導頁（已確認離開）不問；
   * 登入逾時登出時 sessionStorage 已清空，也不問，免得擋住登出。
   */
  window.guardUnload = function (isPlaying) {
    window.addEventListener('beforeunload', (event) => {
      if (leaving || !window.WebGameAuth.signedIn || !isPlaying()) return;
      event.preventDefault();
      // 舊版瀏覽器需要有值的 returnValue 才會顯示提示。
      event.returnValue = '';
      // 詢問開著時頁面的程式全部停住，但時鐘照走：學生過一陣子才按「留下」，那段時間會算進關卡時間與反應時間。
      // 先暫停，詢問關掉後第一個跑到的計時器再恢復（用不受遊戲暫停影響的計時器）。
      window.WebGameRuntime?.pause('unload-prompt');
      notifyLeavePrompt();
      window.WebGameTimers.setTimeout(() => window.WebGameRuntime?.resume('unload-prompt'), 0);
    });
  };

  // 還在送的成績筆數。遊戲常在打完、切到結果畫面時才送最後一筆，那時 isPlaying() 已經是 false。
  let savesInFlight = 0;

  /**
   * 成績送出期間（promise 還沒結束）直接關分頁、重新整理或按上一頁，也先跳瀏覽器的離開詢問。
   * 成績在送出前已經留底（shared/score-outbox.js），關掉也不會丟；
   * 問這一下是讓它這次就送到，不必等下次在這台電腦登入才補送（拿不到成績票的那筆，補送也送不進去）。
   * 透過 leaveTo 導頁與登入逾時登出（sessionStorage 已清空）不問。回傳原本的 promise。
   */
  window.trackSave = function (promise) {
    savesInFlight += 1;
    const done = () => { savesInFlight -= 1; };
    Promise.resolve(promise).then(done, done);
    return promise;
  };

  window.guardUnload(() => savesInFlight > 0);
})();
