// HUD 直立進度條左右位置的 Node 單元測試，不需要瀏覽器。
// 雙人模式玩家 2 的進度條放右側，與玩家 1 左右對稱。
//
// 執行（根目錄）：npm run test:unit

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const VIEWPORT = { x: 100, y: 20, w: 1000, h: 600 };

async function loadHud() {
  return import(new URL('../../DCCS/js/render/hud.js', import.meta.url).href);
}

async function loadTrack() {
  return (await import(new URL('../../DCCS/js/game/track.js', import.meta.url).href)).Track;
}

// 每個字當成一個字級寬（比實際字型寬），記下每段字的左右緣。
function measuringCtx() {
  const boxes = [];
  const size = (ctx) => Number(/([\d.]+)px/.exec(ctx.font)[1]);
  const ctx = {
    boxes,
    measureText: (text) => ({ width: [...text].reduce((sum, ch) => sum + (/[ -~]/.test(ch) ? 0.6 : 1), 0) * size(ctx) }),
    fillText(text, x) {
      const { width } = ctx.measureText(text);
      const left = x - { left: 0, center: 0.5, right: 1 }[ctx.textAlign] * width;
      boxes.push({ text, left, right: left + width });
    },
  };
  for (const name of ['save', 'restore', 'fill', 'beginPath', 'moveTo', 'arcTo', 'closePath']) ctx[name] = () => {};
  return ctx;
}

/** 用遊戲實際的 createHudPainter 畫一格，回傳每段字在畫面上的左右緣（小圖裡的位置加上貼上去的位置）。 */
async function paintedText(t, viewport, state) {
  t.after(() => { delete globalThis.document; });
  globalThis.document = {
    fonts: { addEventListener() {} },
    createElement: () => {
      const ctx = measuringCtx();
      return { boxes: ctx.boxes, getContext: () => ctx };
    },
  };
  const { createHudPainter } = await loadHud();
  const boxes = [];
  const screen = {
    drawImage: (canvas, x) => boxes.push(...canvas.boxes.map(({ text, left, right }) => ({ text, left: left + x, right: right + x }))),
  };
  createHudPainter()(screen, viewport, state);
  return boxes;
}

const isTitle = ({ text }) => '賽道攔截'.includes(text);

test('未指定時進度條在左側（單人與玩家 1 不變）', async () => {
  const { progressBarLayout } = await loadHud();
  const layout = progressBarLayout(VIEWPORT);
  assert.equal(layout.barX, VIEWPORT.x + 0.03 * VIEWPORT.w);
  assert.ok(layout.titleX < layout.barX, '標題在進度條左邊');
});

test('右側進度條與左側左右對稱', async () => {
  const { progressBarLayout } = await loadHud();
  const left = progressBarLayout(VIEWPORT, 'left');
  const right = progressBarLayout(VIEWPORT, 'right');
  const mirror = (x) => 2 * VIEWPORT.x + VIEWPORT.w - x;

  assert.ok(Math.abs(mirror(left.barX + left.barW) - right.barX) < 1e-9);
  assert.ok(Math.abs(mirror(left.titleX) - right.titleX) < 1e-9);
  assert.equal(right.barY, left.barY);
  assert.equal(right.barH, left.barH);
  assert.ok(right.titleX > right.barX + right.barW, '標題在進度條右邊');
  assert.ok(right.barX + right.barW <= VIEWPORT.x + VIEWPORT.w, '進度條不超出畫面');
});

test('HUD 依 progressSide 把標題畫在對應側', async (t) => {
  const center = VIEWPORT.x + VIEWPORT.w / 2;
  const base = { score: 0, elapsed: 30, total: 360, level: 1, remaining: 30 };

  const left = (await paintedText(t, VIEWPORT, { ...base, progressSide: 'left' })).filter(isTitle);
  const right = (await paintedText(t, VIEWPORT, { ...base, progressSide: 'right' })).filter(isTitle);

  assert.equal(left.length, 4);
  assert.ok(left.every((box) => box.right < center));
  assert.equal(right.length, 4);
  assert.ok(right.every((box) => box.left > center));
});

// leave：右上角「離開」的左緣到畫面右緣的距離（DCCS/css 的 .btn-leave）。
for (const [label, w, h, leave] of [['平板橫放', 512, 768, 136], ['平板直放', 384, 1024, 96], ['電腦', 640, 800, 141]]) {
  test(`雙人半邊（${label}）：分數、關卡、剩餘時間不重疊，直排標題不超出畫面、不壓到進度條`, async (t) => {
    const { progressBarLayout } = await loadHud();
    for (const side of ['left', 'right']) {
      const viewport = { x: 0, y: 0, w, h };
      const boxes = await paintedText(t, viewport, { score: 120, elapsed: 30, total: 360, level: 6, remaining: 60, progressSide: side });
      const find = (start) => boxes.find(({ text }) => text.startsWith(start));
      assert.ok(find('得分').right < find('第').left, '分數與關卡');
      assert.ok(find('第').right < find('剩餘').left, '關卡與剩餘時間');
      assert.ok(find('剩餘').right < w - leave, '剩餘時間要避開右上角的「離開」');
      const { barX, barW } = progressBarLayout(viewport, side);
      for (const { left, right } of boxes.filter(isTitle)) {
        assert.ok(left >= 0 && right <= w, '標題在畫面內');
        assert.ok(right <= barX + 0.5 || left >= barX + barW - 0.5, '標題不壓到進度條');
      }
    }
  });
}

test('Track 把 progressSide 交給 HUD，預設為左側', async () => {
  const Track = await loadTrack();
  const common = {
    manifest: JSON.parse(await readFile(new URL('../../DCCS/manifest.json', import.meta.url), 'utf8')),
    images: new Map(),
    input: { takePresses: () => 0 },
    viewport: VIEWPORT,
    rng: Math.random,
    stats: {},
    sessionSeconds: 360,
  };
  assert.equal(new Track(common).progressSide, 'left');
  assert.equal(new Track({ ...common, progressSide: 'right' }).progressSide, 'right');
});

test('雙人頁：只有玩家 2 設定 progressSide 為右側', async () => {
  const source = await readFile(new URL('../../DCCS/js/double.js', import.meta.url), 'utf8');
  const player2 = source.slice(source.indexOf("'player2-game'"));
  const player1 = source.slice(source.indexOf("'player1-game'"), source.indexOf("'player2-game'"));
  assert.match(player2, /progressSide:\s*'right'/);
  assert.doesNotMatch(player1, /progressSide/);
});
