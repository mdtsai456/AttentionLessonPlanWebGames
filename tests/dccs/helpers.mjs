// DCCS 瀏覽器測試共用的登入設定、成績攔截與關卡推進工具。

import { expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

export const FULL_LENGTH = process.env.DCCS_FULL_LENGTH === '1';
export const LEVEL_SECONDS = FULL_LENGTH ? 60 : 10;
export const QUERY = FULL_LENGTH ? '' : '?sessionSeconds=60';
// 成績送到同源的 /api/sessions，由 setup() 的 route 回應（和登入驗證、拿票一樣）。
export const SUBMIT_PATH = '/api/sessions';

/**
 * 這個成績請求是不是賽道攔截的頁面送的（看 Referer）。回到選遊戲頁後，shared/score-outbox.js
 * 會補送這台電腦的暫存，那些不是遊戲送的，setup() 交給下面沒攔截的 /api（不收 POST，回 501），不算進 posts。
 */
export async function sentFromGamePage(request) {
  const referer = await request.headerValue('referer');
  return Boolean(referer) && new URL(referer).pathname.startsWith('/DCCS/');
}
export const screenshotPath = (name) => fileURLToPath(new URL(`../../.context/${name}.png`, import.meta.url));

// 一關的時間加上等待題目離場的餘裕。機器忙時影格變慢，遊戲時間會落後實際時間，所以抓寬一點。
export const LEVEL_TIMEOUT = (LEVEL_SECONDS * 2 + 30) * 1000;

// 假的登入 token 與後端 /auth/me 回傳的學生身分。
const STUDENTS = {
  'token-1': { caseId: 'T01' },
  'token-2': { caseId: 'T02' },
};

/**
 * 寫入大廳登入資料，並攔截登入驗證、拿票與送成績。
 * @param {import('@playwright/test').Page} page
 * @param {'single' | 'double'} mode
 * @param {{delayMs?: number, fail?: boolean, hang?: boolean, hold?: boolean}} [submitOptions]
 *   hold：成績請求先不回應，等測試呼叫回傳的 releaseSubmit() 才回 200。要在「送出中」檢查畫面時用這個，
 *   不要用 delayMs：機器慢時檢查還沒做完，成績就送完、頁面已經導走了（#141）。
 */
export async function setup(page, mode, submitOptions = {}) {
  const posts = [];
  // 開局拿成績票（#147）的每一次請求：{ token, gameId, submissionId }。
  const tickets = [];
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.addInitScript((mode) => {
    // Home 登入時存的身分（shared/login-share.js）；學生的年級、代號、學校由下面的 /auth/me 回應。
    const logins = [{ token: 'token-1', account: 'T0001', currentDay: 1 }];
    if (mode === 'double') logins.push({ token: 'token-2', account: 'T0002', currentDay: 1 });
    window.sessionStorage.setItem('webgame_identity', JSON.stringify({ role: 'student', mode, logins }));
  }, mode);

  // 沒攔截的 /api 照 python -m http.server 回應：GET、HEAD 回 404，其他方法回 501。
  // 根目錄的設定改用共用假後端（tests/support/server.mjs），它會回應 /api；回選遊戲頁時 score-outbox 補送暫存的成績，
  // 會被它當成退回而移出暫存（4xx 是永久退回，501 不是）。#190 第二階段改用共用假後端的帳號與驗票，到時拿掉這段。
  // 要先註冊：Playwright 後註冊的 route 先處理，下面幾個才蓋得過它。
  await page.route('**/api/**', (route) => {
    const method = route.request().method();
    return route.fulfill({ status: method === 'GET' || method === 'HEAD' ? 404 : 501, body: '' });
  });

  await page.route('**/api/auth/me', async (route) => {
    const token = (route.request().headers().authorization || '').replace(/^Bearer /, '');
    const student = STUDENTS[token];
    if (!student) {
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        role: 'student',
        grade: 'G1',
        caseId: student.caseId,
        school: 'TEST',
        studentKey: `G1_${student.caseId}`,
        expiresAt: new Date(Date.now() + 3600e3).toISOString(),
        expiresIn: 3600,
      }),
    });
  });

  // 拿成績票：票寫明是哪個 token、哪一局拿的，測試才能確認送出的成績帶的是本人這一局的票。
  await page.route('**/api/sessions/ticket', async (route) => {
    const token = (route.request().headers().authorization || '').replace(/^Bearer /, '');
    const { gameId, submissionId } = route.request().postDataJSON();
    tickets.push({ token, gameId, submissionId });
    if (!STUDENTS[token]) {
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ticket: `test-ticket|${token}|${submissionId}` }),
    });
  });

  let releaseSubmit = () => {};
  const held = submitOptions.hold ? new Promise((resolve) => { releaseSubmit = resolve; }) : null;

  await page.route(`**${SUBMIT_PATH}`, async (route) => {
    // fallback 才會交給先註冊的 /api 攔截（回 501）；continue 會直接送到共用假後端，它驗票後回 4xx，補送被當成退回。
    if (!(await sentFromGamePage(route.request()))) return route.fallback();
    posts.push(route.request().postDataJSON());
    if (submitOptions.hang) return;
    if (held) await held;
    if (submitOptions.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, submitOptions.delayMs));
    }
    if (submitOptions.fail) {
      await route.abort();
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  return { posts, pageErrors, releaseSubmit, tickets };
}

// 六關都可出題，整場打完最高到第 6 關（SPEC 4.11）。
export const FULL_SESSION_STAGE = 6;
export const FULL_SESSION_LEVELS = '1,2,3,4,5,6';

/** 讀出 payload 裡某個 stats 欄位的值。 */
export function stat(payload, name) {
  const entry = payload.data.stats.find((item) => item.apiname === `DCCS_${name}`);
  return entry ? entry.value : undefined;
}

/**
 * 處理關卡提示與關間畫面，直到 stopWhen 成立。
 * @param {import('@playwright/test').Page} page
 * @param {'single' | 'double'} mode
 * @param {string} stopWhen 'break' | 'level4-clear' | 'session-end'
 * @param {number} timeoutMs
 */
export async function drive(page, mode, stopWhen, timeoutMs) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (stopWhen === 'session-end' && /\/Select\/index\.html/.test(page.url())) {
      return 'navigated';
    }

    const step = await page
      .evaluate(({ mode, stopWhen }) => {
        const visible = (el) => !!el && el.checkVisibility();
        const stageClear = document.querySelector('.shared-stage-clear');

        if (stageClear && !stageClear.hidden) {
          const text = stageClear.textContent;
          if (stopWhen === 'level4-clear' && text.includes('第 4 關結束')) {
            return 'level4-clear';
          }
          document.querySelector('.shared-stage-clear-btn').click();
          return 'stage-clear';
        }

        if (mode === 'double') {
          if (visible(document.getElementById('shared-break'))) return 'break';
          if (visible(document.getElementById('shared-title'))) return 'title';
          if (visible(document.getElementById('shared-level'))) {
            document.getElementById('shared-continue').click();
            return 'level-prompt';
          }
          return 'running';
        }

        if ([...document.querySelectorAll('[data-break="continue"]')].some(visible)) return 'break';
        const resultLobby = [...document.querySelectorAll('[data-result="lobby"]')].find(visible);
        if (resultLobby) {
          if (stopWhen === 'session-end') resultLobby.click();
          return 'result';
        }
        const levelButton = [...document.querySelectorAll('.dccs-level-continue:not([data-break])')]
          .find(visible);
        if (levelButton) {
          levelButton.click();
          return 'level-prompt';
        }
        return 'running';
      }, { mode, stopWhen })
      // 導頁途中 evaluate 可能失敗，下一輪再看。
      .catch(() => 'navigating');

    if (step === 'title') await page.keyboard.press('Space');
    if (step === stopWhen) return step;
    if (stopWhen === 'session-end' && step === 'break') {
      throw new Error('session-end 不應再遇到中場休息畫面');
    }

    await page.waitForTimeout(250);
  }

  throw new Error(`drive: ${timeoutMs}ms 內沒有等到 ${stopWhen}`);
}

export async function reachBreak(page, mode) {
  await page.goto(`${mode === 'double' ? '/DCCS/double.html' : '/DCCS/single.html'}${QUERY}`);
  await drive(page, mode, 'break', 3 * LEVEL_TIMEOUT + 15_000);
}

/** 頁面內的離開確認框（shared/leave-confirm.js）。 */
export function leaveDialog(page) {
  return page.getByRole('dialog', { name: '確定要離開嗎？' });
}

/** 確認框裡的按鈕：'stay' 是「繼續遊戲」，'leave' 是「離開」。 */
export async function answerLeave(page, answer) {
  const name = answer === 'leave' ? '離開' : '繼續遊戲';
  await leaveDialog(page).getByRole('button', { name, exact: true }).click({ timeout: 10_000 });
  await expect(leaveDialog(page)).toHaveCount(0);
}

/**
 * 記錄瀏覽器原生對話框（beforeunload 的「離開網站？」等）。
 * 一律接受，讓導頁照常進行，測試再檢查清單是否為空。
 */
export function recordNativeDialogs(page) {
  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    void dialog.accept();
  });
  return dialogs;
}

/**
 * 記下導向選遊戲頁的每一次導頁請求（包括被後一次導頁取代、沒有完成的那次）。
 * 用來確認離開只導頁一次（#55）。
 */
export function recordLobbyNavigations(page) {
  const navigations = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest() && new URL(request.url()).pathname === '/Select/index.html') {
      navigations.push(request.url());
    }
  });
  return navigations;
}

/** 模擬離頁：beforeunload 被 preventDefault 代表離開保護有作用。 */
export function unloadGuardActive(page) {
  return page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
}

/**
 * 頁面上 dccs.js 載入的 track.js 網址（單人、雙人同一份）。要和 dccs.js 的 import 完全一致，
 * 不然瀏覽器會載入另一份模組，改它的 prototype 觀察不到遊戲裡的 Track。
 */
export const TRACK_MODULE_URL = '/DCCS/js/game/track.js';

/**
 * 開始收集頁面上的 Track 實例，之後用 trackStates 讀進度。
 * 只包一層 render 記下實例，不改題目、計時或判定。
 * @param {import('@playwright/test').Page} page
 * @param {'single' | 'double'} mode
 */
export async function watchTracks(page, mode) {
  await page.evaluate(async (url) => {
    const { Track } = await import(url);
    const render = Track.prototype.render;
    window.watchedTracks = new Set();
    Track.prototype.render = function (...args) {
      window.watchedTracks.add(this);
      return render.apply(this, args);
    };
  }, TRACK_MODULE_URL);
  await expect.poll(() => page.evaluate(() => window.watchedTracks.size))
    .toBe(mode === 'double' ? 2 : 1);
}

/** 每個 Track 目前的遊戲時間、關卡、這題轉了幾格與已記錄的題數。 */
export function trackStates(page) {
  return page.evaluate(() => [...window.watchedTracks].map((track) => ({
    elapsed: track.elapsed,
    level: track.currentLevelNo,
    shapePresses: track._shapePressCount,
    objectPresses: track._objectPressCount,
    rows: track.stats.rows().length,
  })));
}

/**
 * 取出每個 Track 的輸入裡還沒套用的按鍵次數（會清掉）。
 * 不是 0 代表遊戲恢復後會補轉。
 */
export function takeQueuedPresses(page) {
  return page.evaluate(() => [...window.watchedTracks].map((track) =>
    track.input.takePresses('rotateShape') + track.input.takePresses('rotateObject')));
}

/** 按下兩位玩家（單人版同一組）所有轉動輪盤的鍵。 */
export async function pressAllValveKeys(page) {
  for (const key of ['KeyA', 'KeyD', 'ArrowLeft', 'ArrowRight']) {
    await page.keyboard.press(key);
  }
}

/** localStorage 裡等著重送的 DCCS 成績。 */
export function pendingResults(page) {
  return page.evaluate(() => Object.keys(localStorage)
    .filter((key) => key.startsWith('dccs_pending_'))
    .map((key) => JSON.parse(localStorage.getItem(key))));
}
