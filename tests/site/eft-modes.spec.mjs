// 漂浮泡泡單人與雙人都要成立的規則：離開與取消、過關畫面、第 3 關檢查點、中場返回大廳、存檔中不能作答。
// 兩種模式的畫面分開接線，每一則各跑一次。用 page.clock 快轉關卡時間，不作答，每關固定 5 題逾時算錯。
import { test, expect } from '@playwright/test';
import {
  DOUBLE, STUDENT, recordWrites, waitForPageScripts, leaveDialog, sessionsOf, watchNativeDialogs, confirmLeave,
  leaveAndConfirm, stat, stages, EFT_STAGE_RUN_MS, openEft,
} from '../support/helpers.mjs';

// players：每位玩家畫面的選擇器前綴。keys、buttons：每位玩家都按到的作答鍵與畫面按鈕。
const MODES = [
  {
    name: '單人', session: STUDENT, players: [''], caseIds: ['S99'],
    keys: ['ArrowLeft', 'ArrowRight'], buttons: ['[data-direction="left"]'],
  },
  {
    name: '雙人', session: DOUBLE, players: ['.player-1 ', '.player-2 '], caseIds: ['S88', 'S99'],
    keys: ['KeyA', 'ArrowRight'], buttons: ['.player-1 [data-direction="right"]', '.player-2 [data-direction="left"]'],
  },
];

async function playToMidBreak(page) {
  for (let stage = 1; stage <= 3; stage++) {
    await page.clock.runFor(EFT_STAGE_RUN_MS);
    if (stage < 3) await page.click('#stage-continue');
  }
  await expect(page.locator('#mid-break')).toBeVisible();
}

for (const { name, session, players, caseIds, keys, buttons } of MODES) {
  // 每位玩家各一筆第 3 關。
  const midwayOnly = players.map(() => 3);

  async function open(page) {
    const writes = await recordWrites(page);
    await openEft(page, session);
    return writes;
  }

  test(`${name} #41 離開→繼續遊戲不多送、遊戲照常；再離開並確定也不重送中場已送的第 3 關`, async ({ page }) => {
    const writes = await open(page);
    const nativeDialogs = watchNativeDialogs(page);
    await playToMidBreak(page);
    await page.click('#mid-continue');
    await page.clock.runFor(10_000);
    const remaining = page.locator(`${players[0]}[data-ui="remaining"]`);

    await page.click('#leave-btn');
    await expect(leaveDialog(page)).toBeVisible();
    expect(await page.evaluate(() => window.WebGameRuntime.paused)).toBe(true);
    // 確認框開著時本關時間不走。
    const frozen = await remaining.textContent();
    await page.clock.runFor(10_000);
    await expect(remaining).toHaveText(frozen);
    await leaveDialog(page).getByRole('button', { name: '繼續遊戲', exact: true }).click();
    await expect(leaveDialog(page)).toHaveCount(0);
    await page.waitForTimeout(300);
    // 只有中場先送的第 3 關，取消離開不會多送。
    expect(stages(writes)).toEqual(midwayOnly);
    expect(new URL(page.url()).pathname).toBe(`/EFT/${session.mode}.html`);
    expect(await page.evaluate(() => window.WebGameRuntime.paused)).toBe(false);
    await expect(page.locator('#leave-btn')).toBeEnabled();
    // 取消後第 4 關照常進行。
    await page.clock.runFor(10_000);
    await expect(remaining).not.toHaveText(frozen);

    await leaveAndConfirm(page);
    expect(stages(writes)).toEqual(midwayOnly);
    expect(nativeDialogs).toEqual([]);
  });

  // 關卡之間的過關畫面（shared/ui.css，z-index 200）不能蓋住「離開」（#55）：
  // 按得到、照常先確認；取消回到過關畫面，確定後還沒打完第 3 關，什麼都不送直接回大廳。
  test(`${name} #55 過關畫面開著時點得到「離開」：先確認，取消回到過關畫面，確定後不送成績回大廳`, async ({ page }) => {
    const writes = await open(page);
    await waitForPageScripts(page);
    const nativeDialogs = watchNativeDialogs(page);
    await page.clock.runFor(EFT_STAGE_RUN_MS);
    await expect(page.locator('#stage-clear')).toBeVisible();
    const onTop = await page.evaluate(() => {
      const rect = document.getElementById('leave-btn').getBoundingClientRect();
      return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.id;
    });
    expect(onTop).toBe('leave-btn');

    await page.click('#leave-btn', { timeout: 3000 });
    await expect(leaveDialog(page)).toBeVisible();
    await leaveDialog(page).getByRole('button', { name: '繼續遊戲', exact: true }).click();
    await expect(leaveDialog(page)).toHaveCount(0);
    await expect(page.locator('#stage-clear')).toBeVisible();
    await expect(page.locator('#leave-btn')).toBeEnabled();

    await leaveAndConfirm(page);
    expect(sessionsOf(writes)).toHaveLength(0);
    expect(nativeDialogs).toEqual([]);
  });

  test(`${name} #10 第 4 關中途離開，第 3 關檢查點只含前 3 關的資料`, async ({ page }) => {
    const writes = await open(page);
    await playToMidBreak(page);
    await page.click('#mid-continue');
    // 第 4 關再跑 30 秒：每人多 2 題逾時算錯。
    await page.clock.runFor(30_000);
    await leaveAndConfirm(page);
    expect(stages(writes)).toEqual(midwayOnly);
    for (const { body } of sessionsOf(writes)) {
      expect(stat(body, 'EFT_questionCount')).toBe(15);
      expect(stat(body, 'EFT_wrong')).toBe(15);
      expect(stat(body, 'EFT_levelAccuracy')).toBe('0,0,0');
      // 3 關約 181.5 秒加上兩次過關等待；不可含第 4 關的 30 秒。
      expect(stat(body, 'EFT_duration')).toBeLessThan(3 * EFT_STAGE_RUN_MS);
      // R8：endTime 也停在第 3 關結束當下，endTime − startTime 要等於時長（不含中場與第 4 關的 30 秒）。
      expect(Math.abs(body.data.endTime - body.data.startTime - stat(body, 'EFT_duration'))).toBeLessThan(1000);
    }
  });

  test(`${name} #41 中場「返回遊戲大廳」不用確認，送出第 3 關成績一次後直接回大廳`, async ({ page }) => {
    const writes = await open(page);
    const nativeDialogs = watchNativeDialogs(page);
    await playToMidBreak(page);
    await page.click('#mid-lobby');
    await page.waitForURL('**/Select/index.html');
    expect(stages(writes)).toEqual(midwayOnly);
    expect(sessionsOf(writes).map((request) => request.body.data.caseId).sort()).toEqual(caseIds);
    expect(nativeDialogs).toEqual([]);
  });

  test(`${name} R3 確定離開後存檔還在路上：按鍵與按鈕都不算作答，分數不變`, async ({ page }) => {
    const writes = await open(page);
    // 中場先送的第 3 關一直卡著，離開時要等它送完。
    let release;
    const released = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/sessions', async (route) => {
      await released;
      await route.fallback();
    });
    await playToMidBreak(page);
    await page.click('#mid-continue');
    // 第 4 關第 1 題：記憶 1 秒後進入作答。
    await page.clock.runFor(1_200);
    for (const player of players) await expect(page.locator(`${player}[data-ui="feedback"]`)).toHaveText('回答剛才位置的泡泡');
    await confirmLeave(page);
    await expect.poll(() => page.evaluate(() => window.WebGameRuntime.paused)).toBe(true);
    for (const key of keys) await page.keyboard.press(key);
    for (const button of buttons) await page.locator(button).dispatchEvent('click');
    for (const player of players) {
      await expect(page.locator(`${player}[data-ui="feedback"]`)).toHaveText('回答剛才位置的泡泡');
      await expect(page.locator(`${player}[data-ui="score"]`)).toHaveText('0 分');
      expect(await page.locator(`${player}.answer-panel`).getAttribute('data-result')).toBeNull();
    }
    release();
    await page.waitForURL('**/Select/index.html');
    expect(stages(writes)).toEqual(midwayOnly);
  });
}
