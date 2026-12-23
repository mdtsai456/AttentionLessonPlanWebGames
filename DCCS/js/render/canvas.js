// 一位玩家的畫布，蓋滿容器並跟著它的大小與螢幕像素比調整。

/**
 * @param {HTMLElement} container 要有定位（position）
 * @returns {{canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D,
 *   viewport: {x: number, y: number, w: number, h: number}}} viewport 是畫布的像素範圍，大小改變時就地更新。
 */
export function createCanvas(container) {
  const canvas = document.createElement('canvas');
  canvas.className = 'dccs-canvas';
  container.appendChild(canvas);

  const viewport = { x: 0, y: 0, w: 0, h: 0 };

  function fit() {
    const { width, height } = container.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = viewport.w = Math.round(Math.max(1, width) * dpr);
    canvas.height = viewport.h = Math.round(Math.max(1, height) * dpr);
  }

  fit();
  new ResizeObserver(fit).observe(container);

  return { canvas, ctx: canvas.getContext('2d'), viewport };
}
