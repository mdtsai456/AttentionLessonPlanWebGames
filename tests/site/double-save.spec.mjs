import { test, expect } from '@playwright/test';
import { DOUBLE, loginAs, recordWrites, saveMidStage, storedTokens } from '../support/helpers.mjs';
for (const name of ['DAT', 'EFT', 'TGame', 'DCCS']) {
  test(`${name} 雙人各送正確學生及搭檔 token`, async ({ page }) => {
    const writes = await recordWrites(page);
    const ticketRequests = [];
    page.on('request', (request) => {
      if (/\/api\/sessions\/ticket$/.test(request.url())) ticketRequests.push(request.headers());
    });
    await loginAs(page, DOUBLE);
    await page.goto(`${name}/double.html${name === 'DCCS' ? '?sessionSeconds=5' : ''}`);
    await expect.poll(() => page.evaluate(() => !!window.WebGameApi && !!window.WebGameRuntime)).toBe(true);
    const tokens = await storedTokens(page);
    if (name !== 'DCCS') {
      await saveMidStage(page, name, 2);
    } else {
      await expect(page.locator('#player1-game canvas')).toBeVisible();
      // 先確認第 1 關提示。除錯場次在 5 秒後，透過結算流程送出兩筆成績。
      await page.locator('.dccs-level-continue').first().click();
    }
    await expect.poll(() => writes.filter((request) => /\/api\/sessions$/.test(request.url)).length, { timeout: 12000 }).toBe(2);
    const sessions = writes.filter((request) => /\/api\/sessions$/.test(request.url));
    for (const request of sessions) {
      const slot = request.body.data.caseId === 'S99' ? 0 : 1;
      expect(request.body.data).toMatchObject(slot === 0 ? { grade: 'G9', caseId: 'S99', school: 'TEST', mode: 'double' } : { grade: 'G8', caseId: 'S88', school: 'TEST', mode: 'double' });
      expect(request.headers.authorization).toBe('Bearer ' + tokens[slot]);
      expect(request.headers['x-partner-authorization']).toBe('Bearer ' + tokens[1 - slot]);
    }
    // 拿票時就帶搭檔：後端把搭檔簽進票裡，之後和別人登入才補送，pairId 也不會變。
    expect(ticketRequests.length).toBeGreaterThan(0);
    for (const headers of ticketRequests) {
      const slot = tokens.indexOf(headers.authorization.replace('Bearer ', ''));
      expect(headers['x-partner-authorization']).toBe('Bearer ' + tokens[1 - slot]);
    }
  });
}
