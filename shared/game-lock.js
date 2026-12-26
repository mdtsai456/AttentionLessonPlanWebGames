// 同帳號雙分頁玩同一款遊戲的鎖定：見 docs/adr/0006-game-lock.md。
// 每個遊戲頁載入後自動呼叫 start()（讀取 window.WEBGAME_GAME_ID），
// 之後每 10 秒送心跳；shared/leave-confirm.js 的 window.leaveTo 會呼叫 release()，
// 分頁直接關閉時靠心跳逾時（後端預設 30 秒）讓鎖自動換人，不依賴 release 一定送達。
(function (global) {
  const HEARTBEAT_MS = 10000;
  const holders = [];
  // 每次 release() 加一；用來認出「取鎖途中就已經放掉」的回應。
  let releaseCount = 0;

  /** 登入學生的 token。雙人模式兩位玩家的 token 各自取鎖。 */
  function tokensInUse() {
    return global.WebGameAuth.players().map(function (player) {
      return player.token;
    });
  }

  function callLock(path, token, body, options) {
    return fetch("/api/game-lock/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
      ...options,
    });
  }

  /** 顯示無法繼續的提示並暫停遊戲。一次只顯示一個，不會疊出多個提示框。樣式在 ui.css。 */
  function showBlocked(message) {
    if (global.WebGameRuntime) global.WebGameRuntime.pause("game-lock");
    let overlay = document.getElementById("webgame-lock-blocked");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "webgame-lock-blocked";
      overlay.className = "veil";
      overlay.innerHTML =
        '<div class="dialog" role="alertdialog" aria-modal="true" tabindex="-1">' +
        "<h2>無法繼續</h2><p></p>" +
        '<div class="dialog-actions">' +
        '<button type="button" class="btn" data-action="reload">重新載入</button>' +
        '<button type="button" class="btn btn-quiet" data-action="back">返回選遊戲</button>' +
        "</div></div>";
      // 另一個分頁已關閉、或上一個分頁當掉後鎖逾時，重新載入就能再取鎖；不留在沒有出口的畫面。
      overlay.querySelector('[data-action="reload"]').addEventListener("click", function () {
        global.location.reload();
      });
      overlay.querySelector('[data-action="back"]').addEventListener("click", function () {
        global.leaveTo("../Select/index.html");
      });
      // 後面的遊戲已經停住：Tab 只在這兩顆按鈕之間走。
      overlay.addEventListener("keydown", function (event) {
        if (event.key !== "Tab") return;
        event.preventDefault();
        const buttons = [...overlay.querySelectorAll("button")];
        buttons[(buttons.indexOf(document.activeElement) + 1) % buttons.length].focus();
      });
      document.body.appendChild(overlay);
    }
    overlay.querySelector("p").textContent = message;
    // 焦點放在對話框，不放在按鈕：遊戲中途跳出來時，學生正在按的作答鍵不能直接按下「重新載入」。
    overlay.querySelector(".dialog").focus();
  }

  function stopHeartbeat(holder) {
    holder.stopped = true;
    global.WebGameTimers.clearTimeout(holder.timerId);
  }

  // 心跳用不受遊戲暫停影響的原生計時器：game-runtime.js 會把 setTimeout 換成「暫停就停」的版本，
  // 離開確認框、成績未存好的提示、視窗太小暫停時心跳會停掉，30 秒後鎖被別的分頁拿走，
  // 回到遊戲反而看到「已在另一個分頁繼續」。
  function scheduleHeartbeat(holder) {
    holder.timerId = global.WebGameTimers.setTimeout(function () {
      if (holder.stopped) return;
      callLock("heartbeat", holder.token, { gameId: holder.gameId, lockId: holder.lockId })
        .then(function (res) {
          if (holder.stopped) return;
          if (res.status === 409) {
            stopHeartbeat(holder);
            showBlocked("已在另一個分頁繼續這款遊戲。");
            return;
          }
          scheduleHeartbeat(holder);
        })
        .catch(function () {
          // 單次心跳失敗先不處理，下次再試；網路短暫斷線不該擋住正在玩的人。
          if (!holder.stopped) scheduleHeartbeat(holder);
        });
    }, HEARTBEAT_MS);
  }

  function acquireFor(token, gameId) {
    return callLock("acquire", token, { gameId })
      .then(function (res) {
        if (res.status === 409) {
          showBlocked("此遊戲已在另一個分頁進行中，請先關閉該分頁再繼續。");
          return null;
        }
        if (!res.ok) return null; // 其餘失敗（網路、伺服器錯誤）不擋遊戲，寧可漏抓也不要擋到正常遊玩。
        return res.json().then(function (body) {
          return body.lockId;
        });
      })
      .catch(function () {
        return null;
      });
  }

  /** 進入遊戲時呼叫一次。gameId 需與後端 KNOWN_GAME_NAMES 一致（DCCS/DAT/EFT/IM/TGame）。 */
  function start(gameId) {
    const startedIn = releaseCount;
    tokensInUse().forEach(function (token) {
      acquireFor(token, gameId).then(function (lockId) {
        if (!lockId) return;
        const holder = { token, gameId, lockId, timerId: 0, stopped: false };
        // 取鎖回應還沒回來就已經離開或結算（例如剛進頁面馬上重新整理）：立刻放掉，
        // 不然鎖要等 30 秒逾時，重新載入的頁面會被自己擋住。
        if (releaseCount !== startedIn) {
          sendRelease(holder);
          return;
        }
        holders.push(holder);
        scheduleHeartbeat(holder);
      });
    });
  }

  function sendRelease(holder) {
    callLock("release", holder.token, { gameId: holder.gameId, lockId: holder.lockId }, { keepalive: true })
      .catch(function () {});
  }

  /** leaveTo 離開時呼叫；pagehide 時也會呼叫，用 keepalive 盡量送達。 */
  function release() {
    releaseCount += 1;
    const releasing = holders.splice(0, holders.length);
    releasing.forEach(function (holder) {
      stopHeartbeat(holder);
      sendRelease(holder);
    });
  }

  // 離開頁面時放掉鎖；進了上一頁快取（bfcache）又回來時再取一次，否則還原的遊戲畫面沒有鎖、也沒有心跳。
  // 確認離開（leaveTo 已經放掉鎖）後按上一頁回來也一樣：遊戲會接著玩（leave-confirm.js），所以也要鎖。
  // 已經顯示「無法繼續」的頁面不取：它的出口是重新載入。
  global.addEventListener("pagehide", function () {
    release();
  });
  global.addEventListener("pageshow", function (event) {
    if (!event.persisted || !global.WEBGAME_GAME_ID || document.getElementById("webgame-lock-blocked")) return;
    start(global.WEBGAME_GAME_ID);
  });

  global.WebGameLock = { release };

  if (global.WEBGAME_GAME_ID) start(global.WEBGAME_GAME_ID);
})(window);
