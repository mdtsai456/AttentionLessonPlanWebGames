// 切到別的分頁或 App、從 bfcache 返回並等待驗證時，暫停遊戲排程。計時扣除離開頁面與等待驗證的時間，並保留遊戲狀態。
// 遊戲時鐘（now）跟著 performance.now 走：裝置時鐘中途被調快或調慢（例如 Windows 自動校正），
// 關卡截止與時長照樣是實際經過的時間。Date.now 只在 toWallTime 換回裝置時間（startTime／endTime）時用。
(function (global) {
  const timeout = global.setTimeout.bind(global);
  const clear = global.clearTimeout.bind(global);
  const raf = global.requestAnimationFrame.bind(global);
  const cancelRaf = global.cancelAnimationFrame.bind(global);
  const wallNow = Date.now.bind(Date);
  const perfNow = global.performance.now.bind(global.performance);
  // 遊戲時鐘的起點對齊載入時的裝置時間：數值和 Date.now() 一樣是毫秒時間戳，只是之後不受裝置時鐘調整影響。
  // 遊戲時鐘維持整數毫秒（起點、暫停累計、換算差都取整數）：後端的 startTime／endTime 要整數。
  const clockBase = Math.round(wallNow() - perfNow());
  // 裝置時間比 clockBase + performance.now 快多少。載入時是 0；差超過 1 秒才當成裝置時鐘被調整過、重新記下。
  // 平常不重算：Date.now 是整數毫秒，每次重讀會有零頭，同一局的 endTime − startTime 就不會剛好等於 duration。
  const WALL_JUMP_MS = 1000;
  let wallAhead = 0;
  const tasks = new Map();
  const offsets = [];
  // 編號從 10 億起算，不與瀏覽器原生計時器的編號（從 1 起算的小整數）重疊。
  // 否則原生計時器（WebGameTimers，見 require-student.js）的編號交給 clearTimeout 時，會誤刪同號的遊戲排程，
  // 例如雙人賽道攔截其中一位玩家的 requestAnimationFrame，那一側畫面就整個停住。
  let serial = 1e9;
  let paused = false;
  // 暫停原因：每個暫停者各自掛一個，全部解除才真正恢復。
  // 例如離開確認框開著時，登入驗證完成的 resume() 不能讓遊戲繼續跑。
  const holds = new Set();
  let pausedPerf = 0;
  // 累計暫停的時間（performance.now 的毫秒）。
  let perfOffset = 0;

  function arm(task) {
    if (paused) return;
    if (task.frame) {
      task.native = raf((time) => {
        if (!tasks.has(task.id) || paused) return;
        tasks.delete(task.id);
        task.callback(time - perfOffset);
      });
    } else {
      task.due = perfNow() + task.remaining;
      task.native = timeout(() => {
        if (!tasks.has(task.id) || paused) return;
        if (task.interval) { task.remaining = task.delay; arm(task); }
        else tasks.delete(task.id);
        task.callback(...task.args);
      }, task.remaining);
    }
  }
  function schedule(callback, delay, interval, args, frame = false) {
    const id = ++serial;
    const task = { id, callback, args, frame, interval, delay: Math.max(0, Number(delay) || 0), remaining: Math.max(0, Number(delay) || 0) };
    tasks.set(id, task); arm(task); return id;
  }
  // fallback：不是這裡排的編號（例如 WebGameTimers.setTimeout 的回傳值），交給原生的清除函式。
  function remove(id, fallback) {
    const task = tasks.get(id);
    if (!task) { if (id != null) fallback(id); return; }
    if (task.frame) cancelRaf(task.native); else clear(task.native);
    tasks.delete(id);
  }
  global.setTimeout = (fn, delay, ...args) => schedule(fn, delay, false, args);
  global.setInterval = (fn, delay, ...args) => schedule(fn, delay, true, args);
  global.clearTimeout = global.clearInterval = (id) => remove(id, clear);
  global.requestAnimationFrame = (fn) => schedule(fn, 0, false, [], true);
  global.cancelAnimationFrame = (id) => remove(id, cancelRaf);
  global.WebGameRuntime = {
    now: () => clockBase + Math.floor(paused ? pausedPerf : perfNow()) - perfOffset,
    /**
     * 把 now() 的值換成那一刻的裝置時間（加回那一刻以前的暫停，再換成裝置時鐘）。
     * 裝置時鐘中途被調整過，同一局的 startTime、endTime 都用現在的時鐘換算，結束不會早於開始。
     */
    toWallTime(value) {
      const offset = offsets.findLast((point) => value >= point.clock);
      const ahead = wallNow() - (clockBase + perfNow());
      if (Math.abs(ahead - wallAhead) > WALL_JUMP_MS) wallAhead = Math.round(ahead);
      return Math.round(value + (offset ? offset.offset : 0) + wallAhead);
    },
    /** 成績的起訖與時長：duration 是遊戲時鐘的差（不含暫停），startTime、endTime 換成裝置時間。 */
    span(startedAt, endedAt) {
      return { startTime: this.toWallTime(startedAt), endTime: this.toWallTime(endedAt), duration: endedAt - startedAt };
    },
    /** 平均反應時間。沒有任何作答記錄時是 null（而不是 0），讓老師後台顯示「—」而非「0.0秒」。 */
    mean: (samples) => (samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : null),
    get paused() { return paused; },
    pause(reason = "default") {
      holds.add(reason);
      if (paused) return;
      paused = true; pausedPerf = perfNow();
      global.dispatchEvent(new Event("webgame:pause"));
      for (const task of tasks.values()) {
        if (task.frame) cancelRaf(task.native);
        else { clear(task.native); task.remaining = Math.max(0, task.due - pausedPerf); }
      }
    },
    resume(reason = "default") {
      holds.delete(reason);
      if (!paused || holds.size) return;
      // 暫停當下的遊戲時鐘；之後記下的時間在 toWallTime 要加回這次以前所有的暫停。
      const clock = clockBase + Math.floor(pausedPerf) - perfOffset;
      // 往下取整：恢復後的 now() 不會比暫停時小。
      perfOffset += Math.floor(perfNow() - pausedPerf);
      offsets.push({ clock, offset: perfOffset });
      paused = false;
      for (const task of tasks.values()) arm(task);
    },
  };

  // 切到別的分頁或 App：學生看不到題目，這段時間不算關卡時間，也不算反應時間。
  const { document } = global;
  function pauseWhileHidden() {
    if (document.hidden) global.WebGameRuntime.pause("hidden");
    else global.WebGameRuntime.resume("hidden");
  }
  document.addEventListener("visibilitychange", pauseWhileHidden);
  pauseWhileHidden(); // 在背景分頁開的頁面，等學生切過來才開始。
})(window);
