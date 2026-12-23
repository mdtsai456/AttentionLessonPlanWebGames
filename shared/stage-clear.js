// 關卡之間的兩個畫面，五款遊戲共用：每關結束的過關畫面，與第 3 關後的中場休息。樣式在 stage-clear.css。
//   await window.showStageClear(關卡);      // 按「繼續」才往下
//   await window.showMidBreak(回大廳);      // 按「繼續遊玩」才往下；「返回遊戲大廳」執行傳進來的函式
(function () {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('stage-clear.css', document.currentScript.src).href;
  document.head.appendChild(link);

  function build(id, innerHTML) {
    const root = document.createElement('div');
    root.id = id;
    root.className = 'stage-prompt';
    root.hidden = true;
    root.innerHTML = `<section class="stage-prompt-card" role="dialog" aria-modal="true">${innerHTML}</section>`;
    // 作答時按住的 Enter、空白鍵連發過來，不能把剛出現的畫面按掉。
    root.addEventListener('keydown', (event) => { if (event.repeat) event.preventDefault(); });
    document.body.appendChild(root);
    return root;
  }

  const stageClear = build('stage-clear',
    '<div class="stage-prompt-badge"></div>' +
    '<p class="stage-prompt-text">準備開始下一關嘍！</p>' +
    '<button class="stage-prompt-continue" id="stage-continue" type="button">繼續</button>');
  const stageContinue = stageClear.querySelector('button');

  const MID_BREAK_TEXT = '已完成一半的遊玩進度<br>要繼續遊玩嗎？';
  const midBreak = build('mid-break',
    '<div class="stage-prompt-badge">中場休息</div>' +
    `<p class="stage-prompt-text" role="status">${MID_BREAK_TEXT}</p>` +
    '<button class="stage-prompt-continue" id="mid-continue" type="button">繼續遊玩</button>' +
    '<button class="stage-prompt-lobby" id="mid-lobby" type="button">返回遊戲大廳</button>');
  const midBreakText = midBreak.querySelector('p');
  const [midContinue, midLobby] = midBreak.querySelectorAll('button');

  // 焦點跑掉時（例如點了旁邊的空白處）Enter、空白鍵仍可以繼續；焦點在按鈕上就照按鈕自己的行為。
  window.addEventListener('keydown', (event) => {
    if (stageClear.hidden || event.repeat || event.target.closest?.('button')) return;
    if (!['Enter', 'NumpadEnter', 'Space'].includes(event.code)) return;
    event.preventDefault();
    stageContinue.click();
  });

  /** 第 level 關結束。按「繼續」後 resolve。 */
  window.showStageClear = (level) => new Promise((resolve) => {
    stageClear.querySelector('.stage-prompt-badge').textContent = `第 ${level} 關結束`;
    stageClear.hidden = false;
    stageContinue.focus();
    stageContinue.onclick = () => {
      stageClear.hidden = true;
      resolve();
    };
  });

  // Tab 留在中場的兩個按鈕之間。
  midBreak.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    (document.activeElement === midContinue ? midLobby : midContinue).focus();
  });

  /**
   * 中場休息。按「繼續遊玩」後 resolve；按「返回遊戲大廳」執行 exit（saveAndExit：存檔、導頁，期間按鈕都不能按）。
   * exit 之後畫面留著：按上一頁回來（bfcache）時還能再選。
   */
  window.showMidBreak = (exit) => new Promise((resolve) => {
    midBreak.hidden = false;
    midContinue.focus();
    midContinue.onclick = () => {
      midBreak.hidden = true;
      resolve();
    };
    midLobby.onclick = async () => {
      midBreakText.textContent = '正在送出成績…';
      try {
        await exit();
      } finally {
        midBreakText.innerHTML = MID_BREAK_TEXT;
      }
    };
  });
})();
