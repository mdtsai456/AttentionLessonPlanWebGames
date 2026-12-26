// 開著注音輸入法時，按 A／D 的 event.key 是注音符號（例如「ㄇ」「ㄎ」），event.code 才是 KeyA／KeyD。
// 勇闖迷宮與指令出擊要用 event.code 判斷，否則開注音的學生按 A／D 沒反應（雙人勇闖迷宮的玩家 1 整局不能玩）。
/* global keys, state -- IM/app.js 的頂層變數，在 page.evaluate 裡讀 */
import { test, expect } from '@playwright/test';
import { STUDENT, DOUBLE, loginAs, recordWrites, startedPlayers } from '../support/helpers.mjs';

const press = (page, key, code) => page.evaluate(([key, code]) => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true }));
  document.dispatchEvent(new KeyboardEvent('keyup', { key, code, bubbles: true }));
}, [key, code]);

// 依畫面上的題目按鍵，看那位玩家的作答有沒有記到正確的方向。
async function expectAnswer(page, mode, index, key, code, direction) {
  await page.goto(`TGame/${mode}.html`);
  const players = await startedPlayers(page, 'TGame', mode === 'double' ? 2 : 1);
  const state = () => players.evaluate((all, i) => all[i].getState(), index);
  const { question } = await state();
  await press(page, key, code);
  expect((await state()).answers).toEqual([{ level: 1, correct: question.correct === direction }]);
}

test('勇闖迷宮單人：注音輸入法下按 A／D 也會選方向', async ({ page }) => {
  await recordWrites(page);
  await loginAs(page, STUDENT);
  await expectAnswer(page, 'single', 0, 'ㄇ', 'KeyA', 'left');
  await expectAnswer(page, 'single', 0, 'ㄎ', 'KeyD', 'right');
});

test('勇闖迷宮雙人：注音輸入法下玩家 1 按 A／D 也會選方向', async ({ page }) => {
  await recordWrites(page);
  await loginAs(page, DOUBLE);
  await expectAnswer(page, 'double', 0, 'ㄇ', 'KeyA', 'left');
  await expectAnswer(page, 'double', 0, 'ㄎ', 'KeyD', 'right');
  await expectAnswer(page, 'double', 1, 'ArrowLeft', 'ArrowLeft', 'left');
});

test('指令出擊：注音輸入法下按住 A／D 也會走動，放開就停', async ({ page }) => {
  await recordWrites(page);
  await loginAs(page, STUDENT);
  await page.goto('IM/single.html');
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

// 瀏覽器的快捷鍵（Alt＋← 上一頁、Ctrl＋A、Ctrl＋D）不是作答。賽道攔截的在 tests/dccs/touch.spec.mjs。
const MODIFIERS = ['ctrlKey', 'altKey', 'metaKey'];
const pressWith = (page, code) => page.evaluate(([code, modifiers]) => modifiers.map((modifier) =>
  document.dispatchEvent(new KeyboardEvent('keydown', { code, [modifier]: true, bubbles: true, cancelable: true }))), [code, MODIFIERS]);

test('勇闖迷宮：同時按著 Ctrl、Alt、Command 的方向鍵不算作答，也不攔住瀏覽器', async ({ page }) => {
  await recordWrites(page);
  await loginAs(page, STUDENT);
  await page.goto('TGame/single.html');
  const players = await startedPlayers(page, 'TGame');
  // dispatchEvent 回 true：沒有 preventDefault。
  expect(await pressWith(page, 'ArrowLeft')).toEqual([true, true, true]);
  expect(await players.evaluate(([player]) => player.getState().answers)).toEqual([]);
});

test('指令出擊：同時按著 Ctrl、Alt、Command 的方向鍵不會走動，也不攔住瀏覽器', async ({ page }) => {
  await recordWrites(page);
  await loginAs(page, STUDENT);
  await page.goto('IM/single.html');
  await page.locator('#start-stage-btn').click();
  await page.waitForFunction(() => state.stageLive && !state.busy);
  expect(await pressWith(page, 'ArrowLeft')).toEqual([true, true, true]);
  expect(await page.evaluate(() => keys.left)).toBe(false);
});
