// 雙人畫面的題目和單人一樣大（1024×768 的平板）：勇闖迷宮的物品，動物追擊令的題目與說明字。
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, loginAs, pressStart, recordWrites } from '../support/helpers.mjs';

async function open(page, game, mode, size = { width: 1024, height: 768 }) {
  await page.setViewportSize(size);
  await loginAs(page, mode === 'double' ? DOUBLE : STUDENT);
  await page.goto(`${game}/${mode}.html`);
  if (game === 'TGame') await pressStart(page);
  await expect(page.locator(game === 'TGame' ? '.item[src]:not(.is-fading)' : '[data-ui="field"][data-mode="game"]').first()).toBeVisible({ timeout: 20_000 });
}

const boxes = (page, selector) => page.locator(selector).evaluateAll((all) => all.map((element) => {
  const { left, right, top, bottom, width } = element.getBoundingClientRect();
  return { left, right, top, bottom, width };
}));

test('勇闖迷宮：雙人的物品和單人一樣寬，左右兩個不重疊、不超出自己的半邊，走近時也是', async ({ page }) => {
  await recordWrites(page);
  await open(page, 'TGame', 'single');
  const [single] = await boxes(page, '.item');
  const nearScale = () => page.locator('.item').first().evaluate((item) => getComputedStyle(item).getPropertyValue('--near-scale').trim());
  const singleNear = await nearScale();

  for (const size of [{ width: 1024, height: 768 }, { width: 1920, height: 1080 }]) {
    await open(page, 'TGame', 'double', size);
    if (size.width === 1024) expect((await boxes(page, '.item'))[0].width).toBeCloseTo(single.width, 0);
    if (size.width === 1024) expect(await nearScale()).toBe(singleNear);
    for (const near of [false, true]) {
      await page.addStyleTag({ content: '.item{transition:none!important}' });
      await page.evaluate((on) => document.querySelectorAll('.scene').forEach((scene) => scene.classList.toggle('is-near', on)), near);
      const items = await boxes(page, '.item');
      const lanes = await boxes(page, '.lane');
      for (const [index, lane] of lanes.entries()) {
        const [left, right] = items.slice(index * 2, index * 2 + 2);
        expect(right.left - left.right, `${size.width} 走近 ${near}：兩個物品的間隔`).toBeGreaterThanOrEqual(12);
        expect(left.left).toBeGreaterThanOrEqual(lane.left);
        expect(right.right).toBeLessThanOrEqual(lane.right);
      }
    }
  }
});

test('動物追擊令：雙人的題目與說明字和單人一樣大', async ({ page }) => {
  const TEXTS = ['.question strong', '.caption', '.rule', '[data-ui="feedback"]', '.time'];
  const sizes = () => page.evaluate((all) => all.map((selector) => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)), TEXTS);
  await recordWrites(page);
  await open(page, 'DAT', 'single');
  const single = await sizes();
  await open(page, 'DAT', 'double');
  const double = await sizes();
  for (const [index, name] of TEXTS.entries()) expect(double[index], name).toBeGreaterThanOrEqual(single[index] - 0.5);
});

for (const [width, height] of [[1024, 768], [768, 1024], [1366, 650], [1366, 768], [1920, 1080]]) {
  test(`動物追擊令雙人 ${width}×${height}：最長的題目放得下，不壓到剩餘時間，說明不壓到場地`, async ({ page }) => {
    await recordWrites(page);
    await open(page, 'DAT', 'double', { width, height });
    await page.evaluate(() => {
      window.WebGameRuntime.pause('size-test');
      document.querySelectorAll('[data-ui="question-type"]').forEach((el) => { el.textContent = '顏色判斷：色名與字色是否相同？'; });
      document.querySelectorAll('[data-ui="question-text"]').forEach((el) => { el.textContent = '19 − 10 = 11'; });
      document.querySelectorAll('[data-ui="feedback"]').forEach((el) => { el.textContent = '上一題：判斷正確，但準心未對到動物，不計分（連擊歸零）'; });
    });
    const [panels, types, texts, times, fields, rules] = await Promise.all(
      ['.question-panel', '[data-ui="question-type"]', '[data-ui="question-text"]', '.time', '[data-ui="field"]', '.rule'].map((selector) => boxes(page, selector)),
    );
    for (const [index, panel] of panels.entries()) {
      expect(types[index].top).toBeGreaterThanOrEqual(panel.top);
      expect(texts[index].bottom, '題目和剩餘時間').toBeLessThanOrEqual(times[index].top + 1);
      expect(texts[index].left).toBeGreaterThanOrEqual(panel.left);
      expect(texts[index].right).toBeLessThanOrEqual(panel.right);
      expect(panel.bottom, '題目卡和場地').toBeLessThanOrEqual(fields[index].top + 1);
      expect(rules[index].top, '說明和場地').toBeGreaterThanOrEqual(fields[index].bottom - 1);
    }
  });
}
