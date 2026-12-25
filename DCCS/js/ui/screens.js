// 蓋在賽道上的提示畫面：查進度中、開局的關卡提示、儲存中、結算、錯誤。一次只顯示一個。樣式在 css/style.css。
// 載入圖片的等待畫面五款遊戲共用，在 shared/image-wait.js。
// 關卡之間的過關畫面與中場休息五款遊戲共用，在 shared/stage-clear.js。

/** 在 root 裡建立提示畫面。root 要有定位（position），畫面蓋滿它。 */
export function createScreens(root) {
  const screens = [];

  function build(name, className, innerHTML) {
    const screen = document.createElement('div');
    screen.className = `dccs-overlay ${className}`;
    screen.dataset.screen = name;
    screen.hidden = true;
    screen.innerHTML = `<div class="dccs-panel">${innerHTML}</div>`;
    root.appendChild(screen);
    screens.push(screen);
    return screen;
  }

  const loading = build('loading', 'dccs-overlay-notice', '<h1>載入中…</h1>');
  const levelPrompt = build(
    'level', 'dccs-overlay-card',
    '<div class="dccs-level-badge"></div>' +
      '<p class="dccs-level-message"></p>' +
      '<button class="dccs-level-continue" type="button">繼續</button>'
  );
  const saving = build(
    'saving', 'dccs-overlay-notice',
    '<h1>正在送出成績…</h1><p class="dccs-hint">完成後會自動返回遊戲大廳</p>'
  );
  const result = build(
    'result', 'dccs-overlay-card',
    '<div class="dccs-level-badge">挑戰完成！</div>' +
      '<p class="dccs-level-message dccs-result-score"></p>' +
      '<p class="dccs-result-detail"></p>' +
      '<p class="dccs-result-status"></p>' +
      '<button class="dccs-result-lobby" data-action="lobby" type="button">返回遊戲大廳</button>'
  );
  const failure = build(
    'error', 'dccs-overlay-notice',
    '<h1>遊戲出了問題</h1>' +
      '<p class="dccs-hint">請按「重新載入」。還是不行就返回選遊戲，並告訴老師。</p>' +
      '<div class="dccs-error-actions">' +
      '<button class="dccs-error-reload" data-action="reload" type="button">重新載入</button>' +
      '<button class="dccs-error-back" data-action="back" type="button">返回選遊戲</button>' +
      '</div>'
  );

  const levelButton = levelPrompt.querySelector('button');
  const resultLobbyButton = result.querySelector('button');
  const reloadButton = failure.querySelector('[data-action="reload"]');
  reloadButton.addEventListener('click', () => window.location.reload());

  function show(target) {
    for (const screen of screens) screen.hidden = screen !== target;
  }

  return {
    hide() {
      show(null);
    },

    /** 圖片都載好了、這個課次的進度還沒查回來時顯示。 */
    showLoading() {
      show(loading);
    },

    /** 顯示關卡提示，按下「繼續」後 resolve。 */
    promptLevel(level) {
      levelPrompt.querySelector('.dccs-level-badge').textContent = `第 ${level} 關`;
      levelPrompt.querySelector('.dccs-level-message').textContent = `準備開始第 ${level} 關！`;
      show(levelPrompt);
      levelButton.focus();
      return new Promise((resolve) => { levelButton.onclick = resolve; });
    },

    showSaving() {
      show(saving);
    },

    /** 結算畫面。成績送完（finishResult）才能按「返回遊戲大廳」，按下時呼叫 onLobby。 */
    showResult({ correct, accuracy, stage }, { onLobby }) {
      result.querySelector('.dccs-result-score').textContent = `答對 ${correct} 題`;
      result.querySelector('.dccs-result-detail').textContent =
        `正確率 ${Math.round(accuracy * 100)}% · 到達第 ${stage} 關`;
      result.querySelector('.dccs-result-status').textContent = '正在送出成績…';
      resultLobbyButton.disabled = true;
      resultLobbyButton.onclick = onLobby;
      show(result);
    },

    /** 沒存好時，按「返回遊戲大廳」會跳「成績還沒存好」，在那裡說原因、給再試一次。 */
    finishResult(saved) {
      result.querySelector('.dccs-result-status').textContent = saved ? '成績已送出。' : '成績還沒存好。';
      resultLobbyButton.disabled = false;
      resultLobbyButton.focus();
    },

    /** 開局後出了預期外的錯。按「返回選遊戲」時呼叫 onBack。圖片載入失敗不走這裡，等待畫面自己會顯示。 */
    showError({ onBack }) {
      failure.querySelector('[data-action="back"]').onclick = onBack;
      show(failure);
      reloadButton.focus();
    },
  };
}
