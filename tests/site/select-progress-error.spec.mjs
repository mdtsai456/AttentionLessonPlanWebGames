// Select 的進度：讀取失敗時要說明，不能默默顯示 0%，仍可選遊戲；到了那一格才打勾。
import { test, expect } from '@playwright/test';
import { STUDENT, DOUBLE, PLAYER1, firstHalfRecord, loginAs, mockReport } from '../support/helpers.mjs';

const MESSAGE = '進度讀取失敗，請檢查網路後重新整理頁面。';

async function failReport(page, studentKey, how) {
  await page.route(`**/api/students/${studentKey}/report*`, (route) =>
    how === 'abort' ? route.abort('failed') : route.fulfill({ status: 500, body: '{}' }));
}

for (const how of ['abort', '500']) {
  test(`單人進度讀取失敗（${how}）：顯示錯誤，仍可選遊戲進入說明頁`, async ({ page }) => {
    await loginAs(page, STUDENT);
    await failReport(page, 'G9_S99', how);
    await page.goto('Select/index.html');
    await expect(page.locator('#single-stage [data-progress-error="1"]')).toHaveText(MESSAGE);

    await page.locator('#game-list [data-select-game]', { hasText: '賽道攔截' }).click();
    await page.click('#enter-btn');
    await expect(page).toHaveURL(/\/DCCS\/tutorial\.html$/);
  });
}

test('進度一直沒有回應：15 秒後顯示讀取失敗', async ({ page }) => {
  await page.clock.install();
  await loginAs(page, STUDENT);
  let requested = false;
  await page.route(`**/api/students/${PLAYER1.key}/report*`, () => { requested = true; }); // 不回應，請求就這樣掛著
  await page.goto('Select/index.html');
  await expect.poll(() => requested).toBe(true);
  const error = page.locator('#single-stage [data-progress-error="1"]');
  await page.clock.runFor(14_000);
  await expect(error).toHaveText('');
  await page.clock.runFor(1_000);
  await expect(error).toHaveText(MESSAGE);
});

test('雙人只有玩家二讀取失敗：只有玩家二那側顯示錯誤', async ({ page }) => {
  await loginAs(page, DOUBLE);
  await failReport(page, 'G8_S88', 'abort');
  await page.goto('Select/index.html');
  await expect(page.locator('#dual-stage [data-progress-error="2"]')).toHaveText(MESSAGE);
  await expect(page.locator('#dual-stage [data-progress-error="1"]')).toHaveText('');
});

test('進度到了那一格才打勾：0% 沒有勾、50% 勾一半、100% 勾結尾', async ({ page }) => {
  await loginAs(page, STUDENT);
  await mockReport(page, { [PLAYER1.key]: [firstHalfRecord('DAT'), firstHalfRecord('EFT', { stats: { stage: 6 } })] });
  await page.goto('Select/index.html');
  const marks = (game, position) => page.locator(`#game-list [data-game-id="${game}"] .mark-${position}`);
  await expect(marks('DAT', 'mid')).toHaveText('✓');
  await expect(marks('DAT', 'end')).toHaveText('');
  await expect(marks('EFT', 'end')).toHaveText('✓');
  await expect(marks('DCCS', 'mid')).toHaveText('');
  await expect(marks('DCCS', 'end')).toHaveText('');
  // 兩段要真的看得到：遊戲裡直的進度條同名（shared/ui.css），那邊的樣式套過來會把這裡壓成看不見。
  for (const position of ['mid', 'end']) {
    const box = await marks('EFT', position).boundingBox();
    expect(box?.height, `${position} 的高度`).toBeGreaterThan(10);
    expect(box?.width, `${position} 的寬度`).toBeGreaterThan(10);
  }
});

test('讀取成功時不顯示錯誤', async ({ page }) => {
  await loginAs(page, STUDENT);
  await page.goto('Select/index.html');
  await expect(page.locator('#game-list [data-select-game]')).toHaveCount(5);
  await expect(page.locator('#single-stage [data-progress-error="1"]')).toBeHidden();
});
