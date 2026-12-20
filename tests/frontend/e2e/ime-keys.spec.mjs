// 開著注音輸入法時，按 A／D 的 event.key 是注音符號（例如「ㄇ」「ㄎ」），event.code 才是 KeyA／KeyD。
// 勇闖迷宮與指令出擊要用 event.code 判斷，否則開注音的學生按 A／D 沒反應（雙人勇闖迷宮的玩家 1 整局不能玩）。
/* global keys, players, session, state -- 遊戲頁的頂層變數，在 page.evaluate 裡讀 */
import { test, expect } from '@playwright/test';
import { STUDENT, DOUBLE, loginAs, recordWrites } from './helpers.mjs';

const press = (page, key, code) => page.evaluate(([key, code]) => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true }));
  document.dispatchEvent(new KeyboardEvent('keyup', { key, code, bubbles: true }));
}, [key, code]);

test('勇闖迷宮單人：注音輸入法下按 A／D 也會選方向', async ({ page }) => {
  await recordWrites(page);
  await loginAs(page, STUDENT);
  await page.goto('TGame_single/index.html');
  await page.waitForFunction(() => typeof state !== 'undefined' && state.playing && !state.busy, null, { timeout: 30000 });
  await page.evaluate(() => {
    window.__choices = [];
    window.chooseDirection = (choice) => { window.__choices.push(choice); };
  });
  await press(page, 'ㄇ', 'KeyA');
  await press(page, 'ㄎ', 'KeyD');
  expect(await page.evaluate(() => window.__choices)).toEqual(['left', 'right']);
});

test('勇闖迷宮雙人：注音輸入法下玩家 1 按 A／D 也會選方向', async ({ page }) => {
  await recordWrites(page);
  await loginAs(page, DOUBLE);
  await page.goto('TGame_double/index.html');
  await page.waitForFunction(() => typeof session !== 'undefined' && session.playing, null, { timeout: 30000 });
  await page.evaluate(() => {
    window.__choices = [];
    window.chooseDirection = (player, choice) => { window.__choices.push([player === players.p1 ? 'p1' : 'p2', choice]); };
  });
  await press(page, 'ㄇ', 'KeyA');
  await press(page, 'ㄎ', 'KeyD');
  await press(page, 'ArrowLeft', 'ArrowLeft');
  expect(await page.evaluate(() => window.__choices)).toEqual([['p1', 'left'], ['p1', 'right'], ['p2', 'left']]);
});

test('指令出擊：注音輸入法下按住 A／D 也會走動，放開就停', async ({ page }) => {
  await recordWrites(page);
  await loginAs(page, STUDENT);
  await page.goto('IM_single/index.html');
  await page.waitForFunction(() => typeof state !== 'undefined' && state.task && state.rooms.length, null, { timeout: 30000 });
  await page.locator('#start-stage-btn').click();
  await page.waitForFunction(() => state.stageLive && !state.busy);
  const down = (key, code) => page.evaluate(([key, code]) => document.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true })), [key, code]);
  const up = (key, code) => page.evaluate(([key, code]) => document.dispatchEvent(new KeyboardEvent('keyup', { key, code, bubbles: true })), [key, code]);
  await down('ㄇ', 'KeyA');
  expect(await page.evaluate(() => keys.left)).toBe(true);
  await up('ㄇ', 'KeyA');
  expect(await page.evaluate(() => keys.left)).toBe(false);
  await down('ㄎ', 'KeyD');
  expect(await page.evaluate(() => keys.right)).toBe(true);
  await up('ㄎ', 'KeyD');
  expect(await page.evaluate(() => keys.right)).toBe(false);
});
