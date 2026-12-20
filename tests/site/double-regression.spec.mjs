import { test, expect } from '@playwright/test';
import { STUDENT, loginAs, HOME_URL } from '../support/helpers.mjs';
test('雙人 DAT 缺搭檔 token 時不得啟動', async ({ page }) => {
  await loginAs(page, { ...STUDENT, mode: 'double' });
  await page.goto('DAT/double.html');
  await expect(page).toHaveURL(HOME_URL);
});
