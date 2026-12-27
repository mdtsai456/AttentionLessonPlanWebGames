// 停下來等學生按的畫面，五款遊戲共用：每關結束的過關畫面、第 3 關後的中場休息，
// 與開局的開始畫面（漂浮泡泡、勇闖迷宮、賽道攔截；指令出擊用自己的題目卡）。樣式在 ui.css。
//   await window.showStageStart(關卡);      // 按「開始」才往下
//   await window.showStageClear(關卡);      // 按「繼續」才往下
//   await window.showMidBreak(回大廳);      // 按「繼續遊玩」才往下；「返回遊戲大廳」執行傳進來的函式
(function () {
  function build(id, innerHTML) {
    const root = document.createElement('div');
    root.id = id;
    root.className = 'scene-screen stage-prompt';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', `${id}-title`);
    root.hidden = true;
    root.innerHTML = innerHTML;
    // 作答時按住的 Enter、空白鍵連發過來，不能把剛出現的畫面按掉。
    root.addEventListener('keydown', (event) => { if (event.repeat) event.preventDefault(); });
    document.body.appendChild(root);
    return root;
  }

  /** 六關走到哪裡。畫面上的文字已經說了是第幾關，這排點不唸出來。 */
  const DOTS = `<ol class="stage-dots" aria-hidden="true">${'<li></li>'.repeat(window.WebGameSession.STAGE_COUNT)}</ol>`;
  function showDots(root, done) {
    root.querySelectorAll('.stage-dots li').forEach((dot, index) => {
      dot.className = index < done ? 'is-done' : index === done ? 'is-next' : '';
    });
  }

  const stageClear = build('stage-clear',
    '<div class="scene-title stage-prompt-badge" id="stage-clear-title"></div>' +
    DOTS +
    '<p class="scene-text stage-prompt-text"></p>' +
    '<div class="scene-actions"><button class="btn stage-prompt-continue" id="stage-continue" type="button"></button></div>');
  const stageTitle = stageClear.querySelector('.stage-prompt-badge');
  const stageText = stageClear.querySelector('.stage-prompt-text');
  const stageContinue = stageClear.querySelector('button');

  const MID_BREAK_TEXT = '已完成一半的遊玩進度<br>要繼續遊玩嗎？';
  const midBreak = build('mid-break',
    '<div class="scene-title stage-prompt-badge" id="mid-break-title">中場休息</div>' +
    DOTS +
    `<p class="scene-text stage-prompt-text" role="status">${MID_BREAK_TEXT}</p>` +
    '<div class="scene-actions">' +
    '<button class="btn stage-prompt-continue" id="mid-continue" type="button">繼續遊玩</button>' +
    '<button class="btn btn-quiet stage-prompt-lobby" id="mid-lobby" type="button">返回遊戲大廳</button></div>');
  showDots(midBreak, window.WebGameSession.MID_STAGE);
  const midBreakText = midBreak.querySelector('p');
  const [midContinue, midLobby] = midBreak.querySelectorAll('button');

  // 焦點跑掉時（例如點了旁邊的空白處）Enter、空白鍵仍可以繼續；焦點在按鈕上就照按鈕自己的行為。
  window.addEventListener('keydown', (event) => {
    if (stageClear.hidden || event.repeat || event.target.closest?.('button')) return;
    if (!['Enter', 'NumpadEnter', 'Space'].includes(event.code)) return;
    event.preventDefault();
    stageContinue.click();
  });

  /** done：已完成幾關。按下按鈕後 resolve。 */
  const promptStage = ({ title, text, button, done }) => new Promise((resolve) => {
    stageTitle.textContent = title;
    stageText.textContent = text;
    stageContinue.textContent = button;
    showDots(stageClear, done);
    stageClear.hidden = false;
    stageContinue.focus();
    stageContinue.onclick = () => {
      stageClear.hidden = true;
      resolve();
    };
  });

  /** 第 level 關還沒開始（開局）。按「開始」後 resolve。 */
  window.showStageStart = (level) => promptStage({
    title: `第 ${level} 關`, text: `準備開始第 ${level} 關！`, button: '開始', done: level - 1,
  });

  /** 第 level 關結束。按「繼續」後 resolve。 */
  window.showStageClear = (level) => promptStage({
    title: `第 ${level} 關結束`, text: '準備開始下一關嘍！', button: '繼續', done: level,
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
