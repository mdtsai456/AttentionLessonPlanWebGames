// shared/leave-confirm.js 的 saveBeforeLeave 搭配真的 shared/score-outbox.js：
// 「成績已經先留在這台電腦」要看的是這一次存檔的成績，不是這位學生的任何一筆待送（#187 錯誤 3）。
import { test, expect } from '@playwright/test';

const ME = { grade: 'G1', caseId: 'S01', school: 'A' };
const failedDialog = (page) => page.getByRole('alertdialog', { name: '成績還沒存好' });

function score(submissionId, stage) {
  return { lessonId: '1140908_EFT', data: { ...ME, mode: 'single', submissionId, stats: [{ apiname: 'EFT_stage', value: stage }] } };
}

/** 只有 leave-confirm.js 與 score-outbox.js 的頁面；登入與送成績是假的，status 是後端每次回的狀態碼。 */
async function openPage(page, { status, stored = {} }) {
  await page.route('**/__test__/save-before-leave', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><meta charset="utf-8"><title>saveBeforeLeave</title><body></body>',
  }));
  await page.goto('/__test__/save-before-leave');
  await page.evaluate(({ me, status, stored }) => {
    localStorage.clear();
    Object.entries(stored).forEach(([key, value]) => localStorage.setItem(key, value));
    const same = (a, b) => a.grade === b.grade && a.caseId === b.caseId && a.school === b.school;
    window.WebGameAuth = { active: true, mode: 'single', players: () => [{ slot: 1, ...me, token: 't' }] };
    // require-student.js 給的原生計時器（讀退回原因限時用）。
    window.WebGameTimers = { setTimeout: setTimeout.bind(window), clearTimeout: clearTimeout.bind(window) };
    window.WebGameApi = {
      SAVE_TIMEOUT_MS: 10000,
      sessionPlayer: (payload) => (payload && payload.data && same(payload.data, me) ? 0 : -1),
      submitSession: async () => new Response('{"detail":"測試"}', { status, headers: { 'Content-Type': 'application/json' } }),
      // 這一局沒有票，也不能替它拿（真的 ensureTicket 遇到這種成績回傳原物件），照樣送出。
      attachTicket: (payload) => payload,
      ensureTicket: (payload) => Promise.resolve(payload),
      lateTicket: () => Promise.resolve(null),
    };
  }, { me: ME, status, stored });
  for (const src of ['/shared/leave-confirm.js', '/shared/score-outbox.js']) await page.addScriptTag({ url: src });
}

/** 開始存檔（不等它結束：失敗時 saveBeforeLeave 會停在提示框）。 */
async function startSave(page, payload) {
  await page.evaluate((body) => {
    window.saveDone = window.saveBeforeLeave(async () => {
      const res = await window.WebGameOutbox.submit(body);
      return res === true || Boolean(res && res.ok);
    });
  }, payload);
}

test('這一次的成績沒能留底（儲存空間滿了）：即使這位學生還有別的待送，也不說已經留在這台電腦', async ({ page }) => {
  const older = score('older-play', 6);
  // 別的一局還在待送；送出中標記讓載入時的補送先跳過它。
  await openPage(page, {
    status: 500,
    stored: { webgame_pending_1: JSON.stringify(older), webgame_sending_webgame_pending_1: String(Date.now()) },
  });
  // 儲存空間滿了：新的成績寫不進去。
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('webgame_pending_')) throw new DOMException('full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await startSave(page, score('this-play', 3));
  await expect(failedDialog(page)).toBeVisible();
  await expect(failedDialog(page)).not.toContainText('留在這台電腦');
  await expect(failedDialog(page).getByRole('button', { name: '不存了，離開', exact: true })).toBeVisible();
});

test('這一次的成績被後端退回、移到被退回：說已經留在這台電腦，第二個按鈕是「先離開」', async ({ page }) => {
  await openPage(page, { status: 422 });
  await startSave(page, score('this-play', 3));
  await expect(failedDialog(page)).toContainText('系統沒有收下這筆成績');
  await expect(failedDialog(page)).toContainText('成績已經先留在這台電腦');
  await expect(failedDialog(page).getByRole('button', { name: '先離開', exact: true })).toBeVisible();
});
