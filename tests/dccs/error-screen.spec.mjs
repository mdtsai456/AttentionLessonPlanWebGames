// 開局後出了預期外的錯：畫面給學生看得懂的說明與兩條出路，程式的錯誤內容只進主控台。
import { gameScreen, setup, expect, test } from './helpers.mjs';

const INTERNAL = 'internal boom';

/** 讓開局（產生 submissionId）丟出錯誤。 */
async function breakBegin(page) {
  await page.addInitScript((message) => {
    let api;
    Object.defineProperty(window, 'WebGameApi', {
      get: () => api,
      set: (value) => {
        api = { ...value, newSubmissionId: () => { throw new Error(message); } };
      },
    });
  }, INTERNAL);
}

for (const mode of ['single', 'double']) {
  test(`${mode} 出錯時可以重新載入或返回選遊戲，不顯示程式的錯誤內容`, async ({ page }) => {
    await setup(page, mode);
    await breakBegin(page);
    await page.goto(`/DCCS/${mode}.html`);

    const failure = gameScreen(page, 'error');
    const reload = failure.getByRole('button', { name: '重新載入' });
    await expect(failure).toBeVisible({ timeout: 30_000 });
    await expect(failure).not.toContainText(INTERNAL);
    await expect(reload).toBeFocused();

    const reloaded = page.waitForEvent('domcontentloaded');
    await reload.click();
    await reloaded;
    await expect(failure).toBeVisible({ timeout: 30_000 });

    await failure.getByRole('button', { name: '返回選遊戲' }).click();
    await page.waitForURL(/\/Select\/index\.html/);
  });
}
