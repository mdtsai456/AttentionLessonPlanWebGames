// sprite 繪製。背景是畫布的 CSS 背景（css/style.css）。

import { project } from './projection.js';

/**
 * 依 project() 的結果置中繪製 sprite。
 * @param {CanvasRenderingContext2D} ctx
 * @param {HTMLImageElement} image
 * @param {number} z
 * @param {number} lane
 * @param {{x:number,y:number,w:number,h:number}} viewport
 * @param {{ inner?: HTMLImageElement, size?: number }} [opts]
 */
export function drawSprite(ctx, image, z, lane, viewport, opts) {
  const { x, y, size: projectedSize } = project(z, lane, viewport);
  // opts.size 只覆寫尺寸；位置仍使用 project()。
  const size = opts && opts.size !== undefined ? opts.size : projectedSize;
  if (size <= 0 || !image) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(viewport.x, viewport.y, viewport.w, viewport.h);
  ctx.clip();

  drawFitCentered(ctx, image, x, y, size);

  if (opts && opts.inner) {
    drawFitCentered(ctx, opts.inner, x, y, size * 0.5);
  }

  ctx.restore();
}

function drawFitCentered(ctx, image, cx, cy, box) {
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  if (!iw || !ih) return;

  const aspect = iw / ih;
  let drawW = box;
  let drawH = box / aspect;
  if (drawH > box) {
    drawH = box;
    drawW = box * aspect;
  }

  ctx.drawImage(image, cx - drawW / 2, cy - drawH / 2, drawW, drawH);
}
