// 賽道攔截瀏覽器測試共用的登入設定、成績攔截與關卡推進工具。
// 登入、拿成績票、送成績都由共用假後端（tests/support/server.mjs）回應；學生是共用的 PLAYER1、PLAYER2。

import { test as base, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { DOUBLE, STUDENT, checkTicket, leaveDialog, saveFailedDialog, storeSession } from '../support/helpers.mjs';

export { expect, leaveDialog, saveFailedDialog };

// 每個測試送出的成績有沒有帶本人這一局的票（setup() 記下沒帶的）。
const badTicketsByPage = new WeakMap();

/** 同 @playwright/test 的 test，另外在測試結束時檢查 setup() 攔到的成績都帶本人這一局的票。 */
export const test = base.extend({
  page: async ({ page }, use) => {
    const badTickets = [];
    badTicketsByPage.set(page, badTickets);
    await use(page);
    expect(badTickets, '送出的成績要帶本人這一局的票').toEqual([]);
  },
});

export const FULL_LENGTH = process.env.DCCS_FULL_LENGTH === '1';
// 每題約 5.4 秒（Z_SPAWN 38 ÷ TARGET_SPEED 7），每關要比這長才打得完最後一題；別再縮短。
export const LEVEL_SECONDS = FULL_LENGTH ? 60 : 10;
export const QUERY = FULL_LENGTH ? '' : '?sessionSeconds=60';
// 成績送到同源的 /api/sessions，經過 setup() 的 route 再交給共用假後端。
export const SUBMIT_PATH = '/api/sessions';

/**
 * 這個成績請求是不是賽道攔截的頁面送的（看 Referer）。回到選遊戲頁後，shared/score-outbox.js
 * 會補送這台電腦的暫存，那些不是遊戲送的，不算進 setup() 的 posts。
 */
export async function sentFromGamePage(request) {
  const referer = await request.headerValue('referer');
  return Boolean(referer) && new URL(referer).pathname.startsWith('/DCCS/');
}
export const screenshotPath = (name) => fileURLToPath(new URL(`../../.context/${name}.png`, import.meta.url));

// 一關的時間加上等待題目離場的餘裕。機器忙時影格變慢，遊戲時間會落後實際時間，所以抓寬一點。
export const LEVEL_TIMEOUT = (LEVEL_SECONDS * 2 + 30) * 1000;

/**
 * 寫入大廳登入資料（共用的 STUDENT／DOUBLE），記下拿票的請求，並攔截送成績。
 * submitOptions 模擬後端的狀況，遊戲頁送的與回選遊戲頁後 score-outbox 補送的成績都一樣；
 * 沒有指定時交給共用假後端，它驗票後回 201。
 * @param {import('@playwright/test').Page} page
 * @param {'single' | 'double'} mode
 * @param {{delayMs?: number, fail?: boolean, hang?: boolean, hold?: boolean}} [submitOptions]
 *   hold：成績請求先不回應，等測試呼叫回傳的 releaseSubmit() 才送出。要在「送出中」檢查畫面時用這個，
 *   不要用 delayMs：機器慢時檢查還沒做完，成績就送完、頁面已經導走了（#141）。
 */
export async function setup(page, mode, submitOptions = {}) {
  // 遊戲頁送的成績本文（不含 score-outbox 補送的）。
  const posts = [];
  // 開局拿成績票（#147）的每一次請求：{ token, gameId, submissionId }。票由共用假後端發。
  const tickets = [];
  const pageErrors = [];
  const badTickets = badTicketsByPage.get(page);
  if (!badTickets) throw new Error('要用 helpers.mjs 的 test，才會在測試結束時檢查成績票');
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/api/sessions/ticket') return;
    const token = (request.headers().authorization || '').replace(/^Bearer /, '');
    const { gameId, submissionId } = request.postDataJSON();
    tickets.push({ token, gameId, submissionId });
  });

  await storeSession(page, mode === 'double' ? DOUBLE : STUDENT);

  let releaseSubmit = () => {};
  const held = submitOptions.hold ? new Promise((resolve) => { releaseSubmit = resolve; }) : null;

  await page.route(`**${SUBMIT_PATH}`, async (route) => {
    const body = route.request().postDataJSON();
    if (await sentFromGamePage(route.request())) posts.push(body);
    checkTicket(body, badTickets);
    if (submitOptions.hang) return;
    if (held) await held;
    if (submitOptions.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, submitOptions.delayMs));
    }
    if (submitOptions.fail) {
      await route.abort();
      return;
    }
    await route.continue();
  });

  return { posts, pageErrors, releaseSubmit, tickets };
}

// 六關都可出題，整場打完最高到第 6 關。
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

/** 每個 Track 目前的遊戲時間、關卡、這題兩道閥轉了幾格與已記錄的判定數。 */
export function trackStates(page) {
  return page.evaluate(() => {
    // 轉完的格數加上還在排的格數。換題時輪盤重建、從 0 算起。
    const turns = (valve) => (valve ? valve._settledSteps + valve.pendingSteps : 0);
    return [...window.watchedTracks].map((track) => ({
      elapsed: track.elapsed,
      level: track.currentLevelNo,
      shapeTurns: turns(track._valveShape),
      objectTurns: turns(track._valveObject),
      rows: track.stats.rows().length,
    }));
  });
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

/** localStorage 裡等著重送的成績（shared/score-outbox.js 的 webgame_pending_*）。 */
export function pendingResults(page) {
  return page.evaluate(() => Object.keys(localStorage)
    .filter((key) => key.startsWith('webgame_pending_'))
    .map((key) => JSON.parse(localStorage.getItem(key))));
}
