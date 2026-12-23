// 遊戲畫面層。節點限制在 container 內，CSS 可供多實例共用。
// class 一律 dccs- 前綴、不用 id 選擇器：同一頁掛兩個實例也不衝突，也不會和外殼頁的樣式互撞。

const STYLE_ATTR = 'data-dccs-style';

const CSS = `
.dccs-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.72);
  z-index: 10;
  box-sizing: border-box;
  font-family: "Nunito", "MaokenAssortedSans", "Microsoft JhengHei", sans-serif;
  color: #eee;
}
.dccs-overlay[hidden] {
  display: none !important;
}
.dccs-panel {
  background: #14181f;
  border: 1px solid #2c333f;
  border-radius: 12px;
  padding: 2rem 2.5rem;
  min-width: 320px;
  max-width: min(92vw, 480px);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
  box-sizing: border-box;
}
.dccs-panel h1 {
  margin: 0 0 0.75rem;
  font-size: 1.4rem;
  letter-spacing: 0.02em;
}
.dccs-hint {
  margin: 0.35rem 0;
  color: #a8b0bf;
  font-size: 0.95rem;
  line-height: 1.5;
}
.dccs-hint.dccs-small {
  font-size: 0.8rem;
  color: #6b7280;
}
.dccs-overlay-loading {
  font-family: "Nunito", "MaokenAssortedSans", "Microsoft JhengHei", sans-serif;
  color: #2f5d3a;
  background:
    linear-gradient(rgba(255, 255, 255, 0.38), rgba(255, 255, 255, 0.38)),
    url("../Home/img/HomeBack.webp") center / cover no-repeat;
}
.dccs-overlay-loading .dccs-panel {
  min-width: min(78vw, 360px);
  padding: clamp(2rem, 5vh, 2.6rem) clamp(1.6rem, 4vw, 2.4rem);
  text-align: center;
  color: #2f5d3a;
  background: rgba(255, 255, 255, 0.78);
  border: 3px solid rgba(255, 255, 255, 0.95);
  border-radius: 32px;
  box-shadow:
    0 10px 0 rgba(90, 170, 210, 0.22),
    0 22px 36px rgba(80, 140, 90, 0.18);
  backdrop-filter: blur(6px);
}
.dccs-overlay-loading .dccs-panel h1 {
  margin: 0 0 0.45rem;
  color: var(--text-title);
  font-size: clamp(1.55rem, 3vw, 2rem);
  font-weight: 800;
  letter-spacing: 0.04em;
  text-shadow: 0 2px 0 rgba(255, 255, 255, 0.8);
}
.dccs-overlay-loading .dccs-hint {
  margin: 0;
  color: #5b6980;
  font-size: clamp(0.95rem, 1.8vw, 1.12rem);
  font-weight: 700;
}
.dccs-summary {
  display: grid;
  grid-template-columns: auto auto;
  gap: 0.15rem 1rem;
  margin: 0.5rem 0;
  font-size: 0.9rem;
}
.dccs-summary dt {
  margin: 0;
  color: #8993a4;
  text-align: right;
}
.dccs-summary dd {
  margin: 0;
  color: #eee;
  font-variant-numeric: tabular-nums;
}
.dccs-overlay-level {
  padding: clamp(10px, 2.2vw, 30px);
  font-family: "Nunito", "MaokenAssortedSans", "Microsoft JhengHei", sans-serif;
  color: #2f5d3a;
  background:
    linear-gradient(rgba(255, 255, 255, 0.38), rgba(255, 255, 255, 0.38)),
    url("../Home/img/HomeBack.webp") center / cover no-repeat;
}
.dccs-overlay-level .dccs-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: min(86%, 640px);
  min-height: min(52%, 360px);
  min-width: 0;
  max-width: none;
  padding: clamp(56px, 9vh, 88px) clamp(24px, 5vw, 56px) clamp(24px, 4vh, 40px);
  border: 3px solid rgba(255, 255, 255, 0.95);
  border-radius: 32px;
  background: rgba(255, 255, 255, 0.78);
  box-shadow:
    0 10px 0 rgba(90, 170, 210, 0.22),
    0 22px 36px rgba(80, 140, 90, 0.18);
  backdrop-filter: blur(6px);
}
.dccs-level-badge {
  position: absolute;
  top: 0;
  left: 50%;
  transform: translate(-50%, -38%);
  min-width: clamp(160px, 42%, 240px);
  padding: clamp(10px, 1.8vh, 16px) clamp(22px, 4vw, 36px);
  border-radius: 999px;
  background: linear-gradient(var(--btn-sky-top), var(--btn-sky-bottom));
  box-shadow: 0 6px 0 var(--btn-sky-edge), 0 10px 14px rgba(60, 140, 180, 0.28);
  color: #fff;
  font-size: clamp(1.15rem, 2.6vw, 1.7rem);
  font-weight: 800;
  text-align: center;
  white-space: nowrap;
}
.dccs-level-message {
  margin: auto 0;
  color: var(--text-title);
  font-size: clamp(1.45rem, 3vw, 2.15rem);
  font-weight: 800;
  letter-spacing: 0.04em;
  text-align: center;
  text-shadow: 0 2px 0 rgba(255, 255, 255, 0.8);
}
/* 錯誤畫面的「重新載入」與「繼續」同樣式，但用自己的 class，免得被當成關卡的「繼續」。 */
.dccs-level-continue,
.dccs-error-retry {
  width: clamp(160px, 42%, 240px);
  margin: 0;
  padding: clamp(10px, 1.8vh, 14px) 28px;
  border: 0;
  border-radius: 999px;
  background: linear-gradient(var(--btn-green-top), var(--btn-green-bottom));
  color: #fff;
  font: inherit;
  font-size: clamp(1.05rem, 2.2vw, 1.35rem);
  font-weight: 800;
  letter-spacing: 0.04em;
  cursor: pointer;
  box-shadow: 0 6px 0 var(--btn-green-edge), 0 10px 14px rgba(70, 140, 60, 0.28);
}
.dccs-level-continue:hover,
.dccs-level-continue:focus-visible,
.dccs-error-retry:hover,
.dccs-error-retry:focus-visible {
  filter: brightness(1.04);
  outline: none;
}
.dccs-level-continue:active,
.dccs-error-retry:active {
  transform: translateY(4px);
  background: linear-gradient(var(--btn-green-pressed-top), var(--btn-green-pressed-bottom));
  box-shadow: none;
}
.dccs-break-actions {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.75rem;
  width: min(80%, 280px);
}
.dccs-break-actions .dccs-level-continue,
.dccs-break-lobby {
  width: 100%;
}
.dccs-break-lobby {
  padding: clamp(10px, 1.8vh, 14px) 28px;
  border: 0;
  border-radius: 999px;
  background: linear-gradient(var(--btn-sky-top), var(--btn-sky-bottom));
  color: #fff;
  font: inherit;
  font-size: clamp(1.05rem, 2.2vw, 1.35rem);
  font-weight: 800;
  letter-spacing: 0.04em;
  cursor: pointer;
  box-shadow: 0 6px 0 var(--btn-sky-edge), 0 10px 14px rgba(60, 140, 180, 0.28);
}
.dccs-break-lobby:hover,
.dccs-break-lobby:focus-visible {
  filter: brightness(1.04);
  outline: none;
}
.dccs-break-lobby:active {
  transform: translateY(4px);
  background: linear-gradient(var(--btn-sky-pressed-top), var(--btn-sky-pressed-bottom));
  box-shadow: none;
}
.dccs-overlay-result .dccs-result-score {
  margin: auto 0 0.35rem;
}
.dccs-result-detail {
  margin: 0 0 0.45rem;
  color: #5b6980;
  font-size: clamp(1rem, 2vw, 1.2rem);
  font-weight: 700;
  text-align: center;
}
.dccs-overlay-result .dccs-result-status {
  margin: 0 0 1rem;
  color: #5b6980;
  font-size: clamp(0.9rem, 1.6vw, 1.05rem);
  font-weight: 700;
  text-align: center;
}
.dccs-overlay-result .dccs-break-lobby {
  width: clamp(160px, 42%, 240px);
}
`;

function injectStyleOnce() {
  if (document.querySelector(`style[${STYLE_ATTR}]`)) return;
  const style = document.createElement('style');
  style.setAttribute(STYLE_ATTR, '');
  style.textContent = CSS;
  document.head.appendChild(style);
}

function buildOverlay(extraClassName, innerHTML) {
  const overlay = document.createElement('div');
  overlay.className = `dccs-overlay ${extraClassName}`;
  overlay.hidden = true;
  const panel = document.createElement('div');
  panel.className = 'dccs-panel';
  panel.innerHTML = innerHTML;
  overlay.appendChild(panel);
  return overlay;
}

export function createOverlays(container) {
  injectStyleOnce();

  const wrapper = document.createElement('div');
  wrapper.className = 'dccs-overlays';

  const loadingEl = buildOverlay(
    'dccs-overlay-loading',
    '<h1>載入中…</h1><p class="dccs-hint dccs-loading-detail">正在準備素材</p>'
  );
  
  const levelEl = buildOverlay(
    'dccs-overlay-level',
    '<div class="dccs-level-badge"></div>' +
      '<p class="dccs-level-message"></p>' +
      '<button class="dccs-level-continue" type="button">繼續</button>'
  );
  const breakEl = buildOverlay(
    'dccs-overlay-level dccs-overlay-break',
    '<div class="dccs-level-badge">中場休息</div>' +
      '<p class="dccs-level-message">已完成一半的遊玩進度<br>要繼續遊玩嗎？</p>' +
      '<div class="dccs-break-actions">' +
        '<button class="dccs-level-continue" type="button" data-break="continue">繼續遊玩</button>' +
        '<button class="dccs-break-lobby" type="button" data-break="lobby">返回遊戲大廳</button>' +
      '</div>'
  );
  const resultEl = buildOverlay(
    'dccs-overlay-level dccs-overlay-result',
    '<div class="dccs-level-badge">挑戰完成！</div>' +
      '<p class="dccs-level-message dccs-result-score"></p>' +
      '<p class="dccs-result-detail"></p>' +
      '<p class="dccs-hint dccs-result-status"></p>' +
      '<button class="dccs-break-lobby" type="button" data-result="lobby">返回遊戲大廳</button>'
  );
  const errorEl = buildOverlay(
    'dccs-overlay-error',
    '<h1>發生錯誤</h1><p class="dccs-hint dccs-error-detail"></p>' +
      '<button class="dccs-error-retry" type="button" hidden>重新載入</button>'
  );
  const errorRetryButton = errorEl.querySelector('.dccs-error-retry');
  // 重新整理整頁：從頭載入素材，也重新驗證登入，不必處理載入到一半的狀態。
  errorRetryButton.addEventListener('click', () => window.location.reload());

  wrapper.appendChild(loadingEl);

  wrapper.appendChild(levelEl);
  wrapper.appendChild(breakEl);
  wrapper.appendChild(resultEl);
  wrapper.appendChild(errorEl);
  container.appendChild(wrapper);

  const all = [loadingEl, levelEl, breakEl, resultEl, errorEl];
  const levelButton = levelEl.querySelector('.dccs-level-continue');
  const breakContinueButton = breakEl.querySelector('[data-break="continue"]');
  const breakLobbyButton = breakEl.querySelector('[data-break="lobby"]');
  const resultLobbyButton = resultEl.querySelector('[data-result="lobby"]');
  let resolveLevelPrompt = null;
  let resolveBreakPrompt = null;
  let resolveResultLobby = null;

  function settleLevelPrompt() {
    if (!resolveLevelPrompt) return;
    const resolve = resolveLevelPrompt;
    resolveLevelPrompt = null;
    resolve();
  }

  levelButton.addEventListener('click', settleLevelPrompt);

  function settleBreakPrompt(choice) {
    if (!resolveBreakPrompt) return;
    const resolve = resolveBreakPrompt;
    resolveBreakPrompt = null;
    resolve(choice);
  }

  breakContinueButton.addEventListener('click', () => settleBreakPrompt('continue'));
  breakLobbyButton.addEventListener('click', () => settleBreakPrompt('lobby'));

  function settleResultLobby() {
    if (!resolveResultLobby) return;
    const resolve = resolveResultLobby;
    resolveResultLobby = null;
    resolve();
  }

  resultLobbyButton.addEventListener('click', settleResultLobby);

  function showOnly(target) {
    for (const el of all) el.hidden = el !== target;
  }

  function hideAll() {
    for (const el of all) el.hidden = true;
    const active = document.activeElement;
    if (active && active !== document.body && typeof active.blur === 'function') {
      active.blur();
    }
  }

  function showLoading(detail) {
    loadingEl.querySelector('.dccs-loading-detail').textContent = detail || '';
    showOnly(loadingEl);
  }

  

  function showContinueOrLobby() {
    showOnly(breakEl);
    breakContinueButton.focus();
    return new Promise((resolve) => {
      resolveBreakPrompt = resolve;
    });
  }

  function showLevelPrompt(levelNo) {
    levelEl.querySelector('.dccs-level-badge').textContent = `第 ${levelNo} 關`;
    levelEl.querySelector('.dccs-level-message').textContent = `準備開始第 ${levelNo} 關！`;
    showOnly(levelEl);
    levelButton.focus();
    return new Promise((resolve) => {
      resolveLevelPrompt = resolve;
    });
  }

  function showResult(summary, statusText) {
    // 成績還在送出時先停用；這時按下去不會被等待，學生會以為按鈕壞了。
    resultLobbyButton.disabled = true;
    const correct = summary && summary.correct_count != null ? summary.correct_count : 0;
    const accuracy = Math.round(((summary && summary.accuracy) || 0) * 100);
    const stage = summary && summary.stage != null ? summary.stage : 0;
    resultEl.querySelector('.dccs-result-score').textContent = `答對 ${correct} 題`;
    resultEl.querySelector('.dccs-result-detail').textContent =
      `正確率 ${accuracy}% · 到達第 ${stage} 關`;
    resultEl.querySelector('.dccs-result-status').textContent = statusText || '';
    showOnly(resultEl);
  }

  function waitForResultLobby() {
    resultLobbyButton.disabled = false;
    resultLobbyButton.focus();
    return new Promise((resolve) => {
      resolveResultLobby = resolve;
    });
  }

  function setResultStatus(text) {
    resultEl.querySelector('.dccs-result-status').textContent = text || '';
  }

  /** retry 為 true 時顯示「重新載入」按鈕（素材載入失敗時使用）。 */
  function showError(message, { retry = false } = {}) {
    errorEl.querySelector('.dccs-error-detail').textContent = message || '';
    errorRetryButton.hidden = !retry;
    showOnly(errorEl);
    if (retry) errorRetryButton.focus();
  }

  function destroy() {
    settleLevelPrompt();
    settleBreakPrompt('lobby');
    settleResultLobby();
    levelButton.removeEventListener('click', settleLevelPrompt);
    wrapper.remove();
  }

  return {
    showLoading,
    showLevelPrompt,
    showContinueOrLobby,
    showResult,
    waitForResultLobby,
    setResultStatus,
    showError,
    hideAll,
    destroy,
  };
}
