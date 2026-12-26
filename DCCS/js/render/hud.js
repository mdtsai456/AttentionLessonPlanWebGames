// 一位玩家的資訊列、進度條與答對的 ✓。樣子和其他遊戲相同（shared/ui.css）；賽道畫在畫布上，這些是蓋在上面的元素。

const TICK = '<svg class="dccs-tick" viewBox="-1 -1 2 2" aria-hidden="true"><path d="M-.55 0L-.1 .45L.6 -.5"/></svg>';

/**
 * @param {HTMLElement} container 這位玩家的畫面
 * @param {{who?: string, progressSide?: 'left'|'right'}} options
 *   who：資訊列第一格的名稱。progressSide：進度條在哪一邊，雙人的玩家 2 在右側。
 * @returns {(state: {score: number, elapsed: number, total: number, level: number, levels: number,
 *   remaining: number, showTick: boolean}) => void} 每一格畫面都呼叫；內容變了才寫，不讓瀏覽器每格重新排版。
 */
export function createHud(container, { who = '得分', progressSide = 'left' } = {}) {
  container.insertAdjacentHTML('beforeend', `
    <aside class="progress-panel${progressSide === 'right' ? ' progress-panel-right' : ''}">
      <span class="progress-label">賽道攔截</span>
      <div class="progress-track" role="progressbar" aria-label="關卡進度" aria-valuemin="0" aria-valuemax="100"><div></div></div>
    </aside>
    <div class="hud-bar">
      <div class="hud-pill"><span class="hud-chip hud-chip-gold"></span><span class="hud-box" data-hud="score"></span></div>
      <div class="hud-pill"><span class="hud-chip">關卡</span><span class="hud-box" data-hud="level"></span></div>
      <div class="hud-pill"><span class="hud-chip">剩餘</span><span class="hud-box" data-hud="remaining"></span></div>
    </div>${TICK}`);
  container.querySelector('.hud-chip-gold').textContent = who;
  const track = container.querySelector('.progress-track');
  const tick = container.querySelector('.dccs-tick');
  const boxes = Object.fromEntries([...container.querySelectorAll('[data-hud]')].map((box) => [box.dataset.hud, box]));
  const shown = {};
  const update = (name, value, write) => {
    if (shown[name] === value) return;
    shown[name] = value;
    write(value);
  };
  const setText = (name, text) => update(name, text, () => { boxes[name].textContent = text; });

  return ({ score, elapsed, total, level, levels, remaining, showTick }) => {
    setText('score', `${score} 分`);
    setText('level', `${level} / ${levels}`);
    setText('remaining', `${Math.max(0, Math.ceil(remaining))} 秒`);
    // 整場才長滿一次，取到千分之一就看不出一格一格。
    update('progress', Math.min(1, elapsed / total).toFixed(3), (ratio) => {
      track.firstElementChild.style.transform = `scaleY(${ratio})`;
      track.setAttribute('aria-valuenow', Math.round(ratio * 100));
    });
    update('tick', showTick, () => { tick.classList.toggle('is-shown', showTick); });
  };
}
