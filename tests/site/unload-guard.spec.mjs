// 漂浮泡泡、指令出擊、勇闖迷宮：遊戲進行中直接關分頁／重新整理／按上一頁，
// 先跳瀏覽器的離開詢問（guardUnload，shared/leave-confirm.js），避免一不小心就丟掉成績。
// 已在頁面內確認離開、打完六關、登入逾時登出時不問。
// 動物追擊令、賽道攔截用同一個 guardUnload，最後一段確認登入被清掉時也放行。
/* global passStage, state -- IM/app.js 的頂層變數與函式，在 page.evaluate 裡讀 */
import { test, expect } from '@playwright/test';
import { DOUBLE, STUDENT, gamePlayers, loginAs, recordWrites, startedPlayers, waitForPageScripts, leaveDialog, unloadBlocked, watchNativeDialogs } from '../support/helpers.mjs';

// 瀏覽器要有使用者互動過，才會顯示離開詢問；點一下畫面角落（不會按到按鈕）。
async function touch(page) {
  await page.mouse.click(2, 2);
}

/** 關掉分頁（會跑 beforeunload）。有跳出離開詢問就按「留下」，回傳詢問類型；沒問則回傳 null。 */
async function closeAndStay(page) {
  const prompt = page.waitForEvent('dialog', { timeout: 3000 }).catch(() => null);
  await page.close({ runBeforeUnload: true });
  const dialog = await prompt;
  if (!dialog) return null;
  const type = dialog.type();
  await dialog.dismiss();
  return type;
}

async function confirmLeave(page) {
  await page.click('#leave-btn');
  await leaveDialog(page).getByRole('button', { name: '離開', exact: true }).click();
  await page.waitForURL('**/Select/index.html');
}

const GAMES = [
  {
    name: '漂浮泡泡單人',
    session: STUDENT,
    url: 'EFT/single.html',
    ready: (page) => expect(page.locator('[data-ui="bubble-field"] .bubble')).toHaveCount(3),
  },
  {
    name: '漂浮泡泡雙人',
    session: DOUBLE,
    url: 'EFT/double.html',
    ready: (page) => expect(page.locator('.player-2 [data-ui="bubble-field"] .bubble')).toHaveCount(3),
  },
  {
    name: '指令出擊',
    session: STUDENT,
    url: 'IM/single.html',
    ready: (page) => page.waitForFunction(() => typeof state !== 'undefined' && state.playing && state.rooms.length),
  },
  {
    name: '勇闖迷宮單人',
    session: STUDENT,
    url: 'TGame/single.html',
    ready: (page) => startedPlayers(page, 'TGame'),
  },
  {
    name: '勇闖迷宮雙人',
    session: DOUBLE,
    url: 'TGame/double.html',
    ready: (page) => startedPlayers(page, 'TGame', 2),
  },
];

async function open(page, game) {
  await recordWrites(page);
  await loginAs(page, game.session);
  await page.goto(game.url);
  await game.ready(page);
  await touch(page);
}

for (const game of GAMES) {
  test(`${game.name}：遊戲進行中關分頁會先問，按留下就留在遊戲頁`, async ({ page }) => {
    await open(page, game);
    expect(await closeAndStay(page)).toBe('beforeunload');
    expect(page.isClosed()).toBe(false);
    expect(new URL(page.url()).pathname).toBe(`/${game.url}`);
  });

  test(`${game.name}：在頁面內確認離開後導頁，不再跳瀏覽器的離開詢問`, async ({ page }) => {
    await open(page, game);
    const dialogs = watchNativeDialogs(page);
    await confirmLeave(page);
    expect(dialogs).toEqual([]);
  });

  test(`${game.name}：登入逾時登出（sessionStorage 已清空）時不問，免得擋住登出`, async ({ page }) => {
    await open(page, game);
    await page.evaluate(() => sessionStorage.clear());
    expect(await closeAndStay(page)).toBeNull();
  });
}

test('漂浮泡泡單人：打完六關後關分頁不問', async ({ page }) => {
  await page.clock.install();
  await open(page, GAMES[0]);
  for (let stage = 1; stage <= 6; stage++) {
    await page.clock.runFor(65_000);
    if (stage === 3) await page.click('#mid-continue');
    else if (stage < 6) await page.click('#stage-continue');
  }
  await expect(page.locator('[data-ui="results"]')).toBeVisible();
  expect(await closeAndStay(page)).toBeNull();
});

test('漂浮泡泡單人：中場按「返回遊戲大廳」不跳瀏覽器的離開詢問', async ({ page }) => {
  await page.clock.install();
  await open(page, GAMES[0]);
  const dialogs = watchNativeDialogs(page);
  for (let stage = 1; stage <= 3; stage++) {
    await page.clock.runFor(65_000);
    if (stage < 3) await page.click('#stage-continue');
  }
  await page.click('#mid-lobby');
  await page.waitForURL('**/Select/index.html');
  expect(dialogs).toEqual([]);
});

test('指令出擊：打完六關後關分頁不問', async ({ page }) => {
  await open(page, GAMES[2]);
  for (let stage = 1; stage <= 6; stage++) {
    await expect(page.locator('#problem-title')).toHaveText(`第 ${stage} 關`);
    // 用鍵盤按「開始」：它和上一關過關畫面的「繼續」在同一個位置，滑鼠接連點這兩顆會被當成連點擋下（shared/tap-guard.js）。
    await page.locator('#start-stage-btn').press('Enter');
    await page.waitForFunction(() => state.stageLive && !state.busy);
    await page.evaluate(() => passStage());
    if (stage === 3) await page.locator('#mid-continue').click();
    else if (stage < 6) await page.locator('#stage-continue').click();
  }
  await expect(page.locator('#result')).toBeVisible();
  expect(await closeAndStay(page)).toBeNull();
});

// 登入逾時、別的分頁登出或換人時，sessionStorage 先清空才導回 Home；這時還攔的話，
// 「確定離開嗎」會擋住導頁，下一位按「留下」就讓上一位的遊戲留在畫面上。
const LOGOUT_GAMES = [
  { name: '動物追擊令單人', session: STUDENT, url: 'DAT/single.html?mode=game' },
  { name: '動物追擊令雙人', session: DOUBLE, url: 'DAT/double.html?mode=game' },
  { name: '賽道攔截單人', session: STUDENT, url: 'DCCS/single.html' },
  { name: '賽道攔截雙人', session: DOUBLE, url: 'DCCS/double.html' },
];


for (const game of LOGOUT_GAMES) {
  test(`${game.name}：登入被清掉（sessionStorage 已清空）時不攔離開，免得擋住登出`, async ({ page }) => {
    await recordWrites(page);
    await loginAs(page, game.session);
    await page.goto(game.url);
    // 等遊戲進行到離開保護掛上（素材載完、開始作答或出現關卡提示）。
    await expect.poll(() => unloadBlocked(page), { timeout: 30_000 }).toBe(true);
    await page.evaluate(() => sessionStorage.clear());
    expect(await unloadBlocked(page)).toBe(false);
  });
}

// ---------------------------------------------------------------------------
// #145：成績還在送時關分頁，繼續跳離開詢問。遊戲常在打完、切到結果畫面時才送最後一筆，
// 那時 isPlaying() 已經是 false；成績雖然送出前就留底了，問一下讓它這次就送到。
// ---------------------------------------------------------------------------

/**
 * 成績送出的開關：hold 為 true 時請求先不回應，release() 才交給 recordWrites 回 201。
 * 要在 recordWrites 之後呼叫（後註冊的 route 先處理）。
 */
async function holdSaves(page) {
  const control = { hold: false, held: [] };
  await page.route('**/api/sessions', (route) => {
    if (!control.hold) return route.fallback();
    control.held.push(route);
  });
  control.release = async () => {
    control.hold = false;
    for (const route of control.held.splice(0)) await route.fallback();
  };
  return control;
}

const pendingScores = (page) => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('webgame_pending_')).length);

test('選遊戲頁：成績還在送時關分頁會問；送完、或登入被清掉（登出）時不問', async ({ page }) => {
  await recordWrites(page);
  const saves = await holdSaves(page);
  await loginAs(page, STUDENT);
  await page.goto('Select/index.html');
  await waitForPageScripts(page);
  expect(await unloadBlocked(page)).toBe(false);

  saves.hold = true;
  await page.evaluate(() => {
    window.saving = window.WebGameOutbox.submit({
      lessonId: '1140908_EFT',
      data: { grade: 'G9', caseId: 'S99', school: 'TEST', currentDay: 3, startTime: 1, endTime: 2, mode: 'single', submissionId: 'play-1', stats: [{ apiname: 'EFT_stage', value: 6 }] },
    }, { timeoutMs: 30_000 });
  });
  await expect.poll(() => saves.held.length).toBe(1);
  expect(await unloadBlocked(page)).toBe(true);
  // 登入逾時登出時 sessionStorage 先清空：不能擋住導回 Home。
  const session = await page.evaluate(() => { const copy = { ...sessionStorage }; sessionStorage.clear(); return copy; });
  expect(await unloadBlocked(page)).toBe(false);
  await page.evaluate((copy) => Object.entries(copy).forEach(([key, value]) => sessionStorage.setItem(key, value)), session);
  expect(await unloadBlocked(page)).toBe(true);

  await saves.release();
  await page.evaluate(() => window.saving);
  expect(await unloadBlocked(page)).toBe(false);
});

test('漂浮泡泡單人：第 6 關成績還在送時關分頁會問；送完才不問', async ({ page }) => {
  await page.clock.install();
  await recordWrites(page);
  const saves = await holdSaves(page);
  await loginAs(page, STUDENT);
  await page.goto(GAMES[0].url);
  await GAMES[0].ready(page);
  await touch(page);
  for (let stage = 1; stage <= 6; stage++) {
    if (stage === 6) saves.hold = true;
    await page.clock.runFor(65_000);
    if (stage === 3) await page.click('#mid-continue');
    else if (stage < 6) await page.click('#stage-continue');
  }
  await expect(page.locator('[data-ui="results"]')).toBeVisible();
  await expect.poll(() => saves.held.length).toBe(1);
  // 送出前就先留底：這時關掉也不會丟。
  expect(await pendingScores(page)).toBe(1);
  expect(await closeAndStay(page)).toBe('beforeunload');

  await saves.release();
  await expect.poll(() => pendingScores(page)).toBe(0);
  expect(await closeAndStay(page)).toBeNull();
});

test('指令出擊：第 6 關成績還在送時關分頁會問', async ({ page }) => {
  await recordWrites(page);
  const saves = await holdSaves(page);
  await loginAs(page, STUDENT);
  await page.goto(GAMES[2].url);
  await GAMES[2].ready(page);
  await touch(page);
  for (let stage = 1; stage <= 6; stage++) {
    await expect(page.locator('#problem-title')).toHaveText(`第 ${stage} 關`);
    // 用鍵盤按「開始」：它和上一關過關畫面的「繼續」在同一個位置，滑鼠接連點這兩顆會被當成連點擋下（shared/tap-guard.js）。
    await page.locator('#start-stage-btn').press('Enter');
    await page.waitForFunction(() => state.stageLive && !state.busy);
    if (stage === 6) saves.hold = true;
    await page.evaluate(() => passStage());
    if (stage === 3) await page.locator('#mid-continue').click();
    else if (stage < 6) await page.locator('#stage-continue').click();
  }
  await expect(page.locator('#result')).toBeVisible();
  await expect.poll(() => saves.held.length).toBe(1);
  expect(await closeAndStay(page)).toBe('beforeunload');

  await saves.release();
  await expect.poll(() => pendingScores(page)).toBe(0);
  expect(await closeAndStay(page)).toBeNull();
});

test('動物追擊令單人：打完後成績還在送時離開保護還在；送完才放行', async ({ page }) => {
  await recordWrites(page);
  const saves = await holdSaves(page);
  await loginAs(page, STUDENT);
  await page.goto(LOGOUT_GAMES[0].url);
  await expect.poll(() => unloadBlocked(page), { timeout: 30_000 }).toBe(true);
  saves.hold = true;
  // 直接結束這一局（finish 之後不再是遊戲中），再送第 6 關成績。
  await (await gamePlayers(page)).evaluate(([player]) => { player.finish(); void player.save(6); });
  await expect.poll(() => saves.held.length).toBe(1);
  expect(await unloadBlocked(page)).toBe(true);

  await saves.release();
  await expect.poll(() => pendingScores(page)).toBe(0);
  expect(await unloadBlocked(page)).toBe(false);
});

test('離開詢問開著時不計時：過一陣子才按「留下」，那段時間不算進關卡', async ({ page }) => {
  await open(page, GAMES[0]);
  const before = await page.evaluate(() => window.WebGameRuntime.now());
  const prompt = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const dialog = await prompt;
  await new Promise((resolve) => { setTimeout(resolve, 2000); });
  await dialog.dismiss();
  await page.waitForFunction(() => !window.WebGameRuntime.paused);
  const elapsed = await page.evaluate(() => window.WebGameRuntime.now()) - before;
  expect(elapsed).toBeLessThan(1500);
});
