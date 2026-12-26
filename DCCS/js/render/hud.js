// HUD 繪製。字型和頁面其他地方一樣（shared/theme.css 的 --font）：英數字 Nunito、中文貓啃什錦黑。

import { CONFIG } from '../config.js';

/** 決定字級的長度。平常是畫面高度；雙人的半邊（或直放）較窄，改跟著寬度縮小，字才不會疊在一起或超出畫面。 */
const textUnit = ({ w, h }) => Math.min(h, 1.1 * w);

// 畫布讀不到 CSS 變數，這裡照 --font 再寫一次。Nunito 要排前面：貓啃什錦黑的數字是小一號的舊體數字，
// 「0」中間還有一撇，得分 0 看起來不像 0。
const FONT_STACK = '"Nunito", "MaokenAssortedSans", "Microsoft JhengHei", sans-serif';

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x:number,y:number,w:number,h:number}} viewport
 * @param {{score:number, elapsed:number, total:number, level:number, showTick:boolean,
 *          progressSide?: 'left'|'right'}} state
 */
export function drawHud(ctx, viewport, state) {
  const { x: vx, y: vy, w, h } = viewport;
  const {
    score = 0, elapsed = 0, total = 1, level = 0, showTick = false, progressSide = 'left',
  } = state || {};

  ctx.save();

  const scoreRight = drawScorePill(ctx, viewport, score, level);
  drawRemaining(ctx, viewport, state.remaining, scoreRight);
  drawVerticalTitleAndProgress(ctx, viewport, elapsed, total, progressSide);
  if (showTick) {
    drawTick(ctx, vx, vy, w, h);
  }

  ctx.restore();
}

/**
 * 和 drawHud 畫得一樣，但分成上方的字與旁邊的進度條兩張小圖，內容變了才重畫，其餘每一格只把圖貼上去：
 * 量字寬、畫字與圓角框每秒只做幾次，不是 60 次。用法同 drawHud。
 */
export function createHudPainter() {
  const top = createLayer();
  const side = createLayer();
  // 字型比開局晚載好時，用替代字型畫的那張要重畫。
  document.fonts.addEventListener('loadingdone', () => { top.key = side.key = ''; });

  return function paint(ctx, viewport, state) {
    const { w, h } = viewport;
    const { score, elapsed, total, level, remaining, showTick, progressSide } = state;
    const seconds = Math.max(0, Math.ceil(remaining));
    const { barX, barW, barH } = progressBarLayout({ x: 0, y: 0, w, h }, progressSide);
    const filled = Math.round(Math.min(1, elapsed / total) * barH);

    top.paint([w, h, score, level, seconds].join(), w, Math.ceil(0.1 * h), 0, (layer, area) => {
      const scoreRight = drawScorePill(layer, area, score, level);
      drawRemaining(layer, area, seconds, scoreRight);
    }, viewport);
    // 進度條與它外側的直排標題都在這一條裡。
    const sideW = Math.ceil(progressSide === 'right' ? w - barX + 2 : barX + barW + 2);
    side.paint([w, h, filled].join(), sideW, h, progressSide === 'right' ? w - sideW : 0, (layer, area) => {
      drawVerticalTitleAndProgress(layer, area, filled, barH, progressSide);
    }, viewport);

    ctx.drawImage(top.canvas, viewport.x, viewport.y);
    ctx.drawImage(side.canvas, viewport.x + side.left, viewport.y);
    if (showTick) drawTick(ctx, viewport.x, viewport.y, w, h);
  };
}

/** 一張小圖。left 是它在畫面上的左緣；key 沒變就沿用上次畫好的。 */
function createLayer() {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  return {
    canvas,
    key: '',
    left: 0,
    paint(key, w, h, left, draw, viewport) {
      if (this.key === key) return;
      this.key = key;
      this.left = left;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      } else {
        ctx.clearRect(0, 0, w, h);
      }
      // 版面照整個畫面算，只是往左移到這張小圖裡。
      draw(ctx, { x: -left, y: 0, w: viewport.w, h: viewport.h });
    },
  };
}

/** 分數與關卡。寬度放不下兩段字時加寬。回傳右緣的 x。 */
function drawScorePill(ctx, viewport, score, level) {
  const { x: vx, y: vy, w, h } = viewport;
  const pillX = vx + 0.08 * w;
  const pillY = vy + 0.02 * h;
  const pillH = 0.07 * textUnit(viewport);
  const radius = pillH / 2;
  const scoreText = `得分 ${score}`;
  // 關卡總數由 manifest 決定，此處只顯示目前序號。
  const levelText = `第 ${level} 關`;
  const fontSize = Math.round(pillH * 0.4);
  const scoreFont = `bold ${fontSize}px ${FONT_STACK}`;
  const levelFont = `${fontSize}px ${FONT_STACK}`;

  ctx.font = scoreFont;
  const scoreW = ctx.measureText(scoreText).width;
  ctx.font = levelFont;
  const levelW = ctx.measureText(levelText).width;
  const barMargin = 0.0234 * w;
  const pillW = Math.max(0.26 * w, scoreW + levelW + fontSize * 0.6 + barMargin * 2);

  ctx.save();
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = '#111111';
  roundRect(ctx, pillX, pillY, pillW, pillH, radius);
  ctx.fill();
  ctx.restore();

  // SCORE_BAR_FULL 是分數條的滿格顯示基準。分數可超過此值。
  const barX = pillX + barMargin;
  const barY = pillY + pillH * 0.66;
  const barW = pillW * 0.42;
  const barH = pillH * 0.16;
  const scoreRatio = Math.max(0, Math.min(1, score / CONFIG.SCORE_BAR_FULL));

  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,0.25)';
  roundRect(ctx, barX, barY, barW, barH, barH / 2);
  ctx.fill();
  ctx.fillStyle = '#4caf50';
  roundRect(ctx, barX, barY, Math.max(barH, barW * scoreRatio), barH, barH / 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = scoreFont;
  ctx.fillText(scoreText, pillX + barMargin, pillY + pillH * 0.38);
  ctx.textAlign = 'right';
  ctx.font = levelFont;
  ctx.fillText(levelText, pillX + pillW - barMargin, pillY + pillH * 0.38);
  ctx.restore();

  return pillX + pillW;
}

/** 剩餘時間放在正中間；和左邊的分數碰到時往右讓開。 */
function drawRemaining(ctx, viewport, remaining, scoreRight) {
  const { x: vx, y: vy, w, h } = viewport;
  const seconds = Math.max(0, Math.ceil(Number(remaining) || 0));
  const label = `剩餘 ${seconds} 秒`;
  const fontSize = Math.round(textUnit(viewport) * 0.038);

  ctx.save();
  ctx.font = `bold ${fontSize}px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const textW = ctx.measureText(label).width;
  const padX = fontSize * 0.55;
  const boxW = textW + padX * 2;
  const boxH = fontSize * 1.7;
  const boxX = Math.max(vx + (w - boxW) / 2, scoreRight + 0.012 * w);
  const boxY = vy + h * 0.02;

  ctx.globalAlpha = 0.55;
  ctx.fillStyle = '#111111';
  roundRect(ctx, boxX, boxY, boxW, boxH, boxH / 2);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(label, boxX + boxW / 2, boxY + boxH / 2);
  ctx.restore();
}

/**
 * 直立進度條與標題的位置。雙人模式的玩家 2 放右側，與左側玩家左右對稱。
 * @param {{x:number,y:number,w:number,h:number}} viewport
 * @param {'left'|'right'} side
 */
export function progressBarLayout(viewport, side = 'left') {
  const { x: vx, y: vy, w, h } = viewport;
  const barW = 0.018 * w;
  const titleSize = Math.round(0.028 * textUnit(viewport));
  // 進度條外側要放得下一個字寬的標題，不壓到進度條、不超出畫面。
  const gap = Math.max(0.012 * w, titleSize / 2);
  const inset = Math.max(0.03 * w, gap + titleSize / 2 + 0.006 * w);
  const barX = side === 'right' ? vx + w - inset - barW : vx + inset;
  // 標題排在進度條外側：左側時在左邊，右側時在右邊。
  const titleX = side === 'right' ? barX + barW + gap : barX - gap;
  return { barX, barY: vy + 0.14 * h, barW, barH: 0.72 * h, titleX, titleSize };
}

function drawVerticalTitleAndProgress(ctx, viewport, elapsed, total, side) {
  const { barX, barY, barW, barH, titleX, titleSize } = progressBarLayout(viewport, side);
  const ratio = total > 0 ? Math.max(0, Math.min(1, elapsed / total)) : 0;

  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,0.25)';
  roundRect(ctx, barX, barY, barW, barH, barW / 2);
  ctx.fill();

  const fillH = barH * ratio;
  ctx.fillStyle = '#2196f3';
  roundRect(ctx, barX, barY + (barH - fillH), barW, fillH, barW / 2);
  ctx.fill();
  ctx.restore();

  // 直立標題：文字逐字向下排列於進度條外側。
  const title = '賽道攔截';
  let titleY = barY;

  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${titleSize}px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const ch of title) {
    ctx.fillText(ch, titleX, titleY);
    titleY += titleSize * 1.15;
  }
  ctx.restore();
}

// 向下移動，避開右上角的離開按鈕。該按鈕的 z-index 高於 canvas，會遮住 ✓。
function drawTick(ctx, vx, vy, w, h) {
  const cx = vx + w * 0.90;
  const cy = vy + h * 0.18;
  const r = h * 0.045;

  ctx.save();
  ctx.strokeStyle = '#2ecc40';
  ctx.lineWidth = r * 0.35;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.55, cy);
  ctx.lineTo(cx - r * 0.1, cy + r * 0.45);
  ctx.lineTo(cx + r * 0.6, cy - r * 0.5);
  ctx.stroke();
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}
