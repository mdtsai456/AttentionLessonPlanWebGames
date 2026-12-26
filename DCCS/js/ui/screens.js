// 蓋在賽道上的提示畫面：查進度中、開局的關卡提示、儲存中、結算、錯誤。一次只顯示一個。樣式在 shared/ui.css。
// 載入圖片的等待畫面五款遊戲共用，在 shared/image-wait.js。
// 關卡之間的過關畫面與中場休息五款遊戲共用，在 shared/stage-clear.js。

/** 在 root 裡建立提示畫面。root 要有定位（position），畫面蓋滿它。 */
export function createScreens(root) {
  const screens = [];

  function build(name, innerHTML) {
    const screen = document.createElement('div');
    screen.className = 'scene-screen dccs-screen';
    screen.dataset.screen = name;
    screen.hidden = true;
    screen.innerHTML = innerHTML;
    root.appendChild(screen);
    screens.push(screen);
    return screen;
  }

  const loading = build('loading', '<div class="scene-title">載入中…</div>');
  const levelPrompt = build(
    'level',
    '<div class="scene-title dccs-level-badge"></div>' +
      '<p class="scene-text dccs-level-message"></p>' +
      '<div class="scene-actions"><button class="btn dccs-level-continue" type="button">開始</button></div>'
  );
  const saving = build(
    'saving',
    '<div class="scene-title">正在送出成績…</div><p class="scene-text">完成後會自動返回遊戲大廳</p>'
  );
  const result = build(
    'result',
    '<div class="scene-title dccs-level-badge">挑戰完成！</div>' +
      '<p class="scene-text dccs-level-message dccs-result-score"></p>' +
      '<p class="scene-text dccs-result-detail"></p>' +
      '<p class="scene-text dccs-result-status"></p>' +
      '<div class="scene-actions"><button class="btn dccs-result-lobby" data-action="lobby" type="button">返回遊戲大廳</button></div>'
  );
  const failure = build(
    'error',
    '<div class="scene-title">遊戲出了問題</div>' +
      '<p class="scene-text">請按「重新載入」。還是不行就返回選遊戲，並告訴老師。</p>' +
      '<div class="scene-actions">' +
      '<button class="btn dccs-error-reload" data-action="reload" type="button">重新載入</button>' +
      '<button class="btn btn-quiet dccs-error-back" data-action="back" type="button">返回選遊戲</button>' +
      '</div>'
  );

  for (const screen of [levelPrompt, result, failure]) {
    const title = screen.querySelector('.scene-title');
    title.id = `dccs-${screen.dataset.screen}-title`;
    screen.setAttribute('role', 'dialog');
    screen.setAttribute('aria-modal', 'true');
    screen.setAttribute('aria-labelledby', title.id);
  }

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

    /** 顯示關卡提示，按下「開始」後 resolve。 */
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
