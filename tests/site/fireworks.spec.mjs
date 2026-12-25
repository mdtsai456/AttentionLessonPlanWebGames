// 煙火照實際經過的時間推進：螢幕更新率是 60 或 120Hz，快慢都一樣。
import { test, expect } from '@playwright/test';

/** 用固定的亂數與假的影格時間放煙火，回傳第一發爆開（一格裡畫的點突然變多）的時間（毫秒）。 */
async function firstBurstAt(page, hz) {
  await page.goto('Home/index.html');
  await page.addScriptTag({ url: '/shared/fireworks.js' });
  return page.evaluate((rate) => {
    let next = null;
    let dots = 0;
    window.requestAnimationFrame = (callback) => { next = callback; return 1; };
    Math.random = () => 0.5;
    const { arc } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.arc = function count(...args) {
      dots += 1;
      return arc.apply(this, args);
    };
    window.showFireworks('測試');
    for (let frame = 1; frame <= rate * 3; frame += 1) {
      dots = 0;
      next(1000 + (frame * 1000) / rate);
      if (dots > 50) return (frame * 1000) / rate;
    }
    return null;
  }, hz);
}

test('60Hz 與 120Hz 的煙火在同一個時間爆開', async ({ page }) => {
  const at60 = await firstBurstAt(page, 60);
  const at120 = await firstBurstAt(page, 120);
  expect(at60).toBeGreaterThan(500);
  expect(Math.abs(at60 - at120)).toBeLessThan(40);
});
