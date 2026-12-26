// 一位玩家的畫布，蓋滿容器並跟著它的大小與螢幕像素比調整。

/**
 * @param {HTMLElement} container 要有定位（position）
 * @returns {{canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, onResize: () => void,
 *   viewport: {x: number, y: number, w: number, h: number}}} viewport 是畫布的像素範圍，大小改變時就地更新。
 *   改大小會清空畫布：遊戲停住時沒有下一格來重畫，所以改完立刻呼叫 onResize（由 dccs.js 換成重畫）。
 */
export function createCanvas(container) {
  const canvas = document.createElement('canvas');
  canvas.className = 'dccs-canvas';
  container.appendChild(canvas);

  const viewport = { x: 0, y: 0, w: 0, h: 0 };
  const surface = { canvas, ctx: canvas.getContext('2d'), viewport, onResize: () => {} };

  function fit() {
    const { width, height } = container.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(Math.max(1, width) * dpr);
    const h = Math.round(Math.max(1, height) * dpr);
    if (w === viewport.w && h === viewport.h) return;
    canvas.width = viewport.w = w;
    canvas.height = viewport.h = h;
    surface.onResize();
  }

  // 視窗拖到像素比不同的螢幕時，CSS 大小沒變、ResizeObserver 不會通知，要另外聽。
  function watchPixelRatio() {
    window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      .addEventListener('change', () => { fit(); watchPixelRatio(); }, { once: true });
  }

  fit();
  new ResizeObserver(fit).observe(container);
  watchPixelRatio();
  return surface;
}
