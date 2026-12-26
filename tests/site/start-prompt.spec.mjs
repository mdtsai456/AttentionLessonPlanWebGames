// 漂浮泡泡與勇闖迷宮：載入完先停在「第 N 關・開始」，按了才出題與計時（賽道攔截、指令出擊本來就這樣）。
import { test, expect } from '@playwright/test';
import {
  DOUBLE, STUDENT, PLAYER1, firstHalfRecord, gamePlayers, loginAs, mockReport, recordWrites, unloadBlocked, waitForPageScripts,
} from '../support/helpers.mjs';

const startPrompt = (page) => page.getByRole('dialog', { name: /^第 \d 關$/ });
const startButton = (page) => page.getByRole('button', { name: '開始', exact: true });

async function open(page, path, session, records = {}) {
  await recordWrites(page);
  await mockReport(page, records);
  await loginAs(page, session);
  await page.goto(path);
  await waitForPageScripts(page);
  await expect(startPrompt(page)).toBeVisible({ timeout: 20_000 });
}

for (const [game, mode, session, question] of [
  ['EFT', 'single', STUDENT, '.bubble'],
  ['EFT', 'double', DOUBLE, '.bubble'],
  ['TGame', 'single', STUDENT, '.item[src]:not(.is-fading)'],
  ['TGame', 'double', DOUBLE, '.item[src]:not(.is-fading)'],
]) {
  test(`${game}/${mode}.html：按「開始」才出題與計時`, async ({ page }) => {
    await open(page, `${game}/${mode}.html`, session);
    await expect(startPrompt(page)).toContainText('準備開始第 1 關');
    await expect(startButton(page)).toBeFocused();

    // 停一陣子也不會自己開始；還沒開始，關掉頁面不必問。
    await page.waitForTimeout(1500);
    await expect(page.locator(question)).toHaveCount(0);
    expect(await unloadBlocked(page)).toBe(false);

    const clickedAt = Date.now();
    await page.keyboard.press('Enter');
    await expect(startPrompt(page)).toBeHidden();
    await expect(page.locator(question).first()).toBeVisible();
    expect(await unloadBlocked(page)).toBe(true);

    // 停在開始畫面的時間不算進這一局。
    const sent = page.waitForRequest((request) => request.url().endsWith('/api/sessions') && request.method() === 'POST');
    await (await gamePlayers(page)).evaluate((players) => players[0].save(3));
    const { stats, startTime } = (await sent).postDataJSON().data;
    const duration = stats.find(({ apiname }) => apiname === `${game}_duration`).value;
    expect(duration).toBeLessThanOrEqual(Date.now() - clickedAt);
    expect(startTime).toBeGreaterThanOrEqual(clickedAt - 5);
  });
}

for (const game of ['EFT', 'TGame']) {
  test(`${game}：這個課次已完成前半時，開始畫面寫第 4 關`, async ({ page }) => {
    await open(page, `${game}/single.html`, STUDENT, { [PLAYER1.key]: [firstHalfRecord(game)] });
    await expect(startPrompt(page)).toContainText('準備開始第 4 關');
  });
}
