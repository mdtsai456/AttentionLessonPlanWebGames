// 成績 payload 與送出（SPEC 4.13）。回傳物件就是平台實際收到的內容。

import { resolveSubmitUrl } from './apiBase.js';

const STATS_PREFIX = 'DCCS_';
const SUBMIT_TIMEOUT_MS = 15_000;

// 成績送出前先暫存於 localStorage，送成功才刪掉；失敗的留著供下次開始時重送。使用固定的 key 前綴。
const PENDING_PREFIX = 'dccs_pending_';

// 「這筆暫存正在送」的標記，格式同 shared/score-outbox.js：key 是 SENDING_PREFIX + 暫存的 key，
// 值是開始送的毫秒。補送（這一頁、或別的分頁的 score-outbox.js）看到新的標記就跳過，不會同一筆送兩次。
// 頁面關掉時拿掉這一頁的標記（請求會被中斷）；當掉沒拿掉的，超過 SENDING_TTL_MS 就不算數。
const SENDING_PREFIX = 'webgame_sending_';
const SENDING_TTL_MS = 60_000;
const sendingHere = new Set();

// 將伺服器永久拒絕的 payload 移至此 key 前綴。不再重送，並保留資料。
// 例如，school 未登記於平台名錄時，伺服器回傳 400。重試無法解決此錯誤，
// 若保留在待送佇列，會阻止後續有效成績送出。
const REJECTED_PREFIX = 'dccs_rejected_';

// 這些 4xx 錯誤可重試。其餘 4xx 錯誤視為永久拒絕。
const RETRYABLE_CLIENT_STATUSES = new Set([401, 403, 408, 429]);

function isPermanentRejection(status) {
  if (typeof status !== 'number') return false;
  if (status < 400 || status >= 500) return false;
  return !RETRYABLE_CLIENT_STATUSES.has(status);
}

function requiredInteger(value, name) {
  const normalized =
    value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'ms')
      ? Number(value.ms)
      : Number(value);
  if (!Number.isSafeInteger(normalized)) {
    throw new Error(`buildPayload: ${name} must be a safe integer`);
  }
  return normalized;
}

/**
 * @param {{lessonId: string, student: object, summary: object}} args
 * @returns {object}
 */
export function buildPayload({ lessonId, student, summary }) {
  const { grade, caseId, school, currentDay, startTime, endTime } = student || {};
  const normalizedCurrentDay = requiredInteger(currentDay, 'currentDay');
  const normalizedStartTime = requiredInteger(startTime, 'startTime');
  const normalizedEndTime = requiredInteger(endTime, 'endTime');

  const stats = [
    { apiname: `${STATS_PREFIX}correct`, value: summary.correct_count },
    { apiname: `${STATS_PREFIX}wrong`, value: summary.wrong_count },
    { apiname: `${STATS_PREFIX}accuracy`, value: summary.accuracy },
    { apiname: `${STATS_PREFIX}duration`, value: summary.duration },
    { apiname: `${STATS_PREFIX}stage`, value: summary.stage },
    { apiname: `${STATS_PREFIX}frameCorrectCount`, value: summary.frameCorrectCount },
    { apiname: `${STATS_PREFIX}frameWrongCount`, value: summary.frameWrongCount },
    { apiname: `${STATS_PREFIX}categoryCorrectCount`, value: summary.categoryCorrectCount },
    { apiname: `${STATS_PREFIX}categoryWrongCount`, value: summary.categoryWrongCount },
    { apiname: `${STATS_PREFIX}modelCorrectCount`, value: summary.modelCorrectCount },
    { apiname: `${STATS_PREFIX}modelWrongCount`, value: summary.modelWrongCount },
    { apiname: `${STATS_PREFIX}levelsPlayed`, value: summary.levelsPlayed },
  ];

  const played = Array.isArray(summary.levelAccuracy) ? summary.levelAccuracy : [];
  const stageCount = Number(summary.stage);
  const kept = Number.isFinite(stageCount) && stageCount > 0
    ? played.slice(0, stageCount)
    : played;
  if (kept.length) {
    stats.push({
      apiname: `${STATS_PREFIX}levelAccuracy`,
      value: kept.map((value) => Number(value.toFixed(4))).join(','),
    });
  }
  if (Number.isFinite(summary.avgReactionMs)) {
    stats.push({ apiname: `${STATS_PREFIX}avgReactionMs`, value: summary.avgReactionMs });
  }
  if (Number.isFinite(summary.questionCount)) {
    stats.push({ apiname: `${STATS_PREFIX}questionCount`, value: summary.questionCount });
  }

  return {
    lessonId,
    data: {
      grade,
      caseId,
      school,
      currentDay: normalizedCurrentDay,
      startTime: normalizedStartTime,
      endTime: normalizedEndTime,
      mode: 'single',
      stats,
    },
  };
}

/**
 * 只執行 POST，不暫存資料。失敗時拋出錯誤，由呼叫端處理。
 * @param {object} payload
 * @param {string} url
 * @returns {Promise<string>} 伺服器回應的原始內容
 */
async function postPayload(payload, url, player) {
  // 逾時用原生計時器：確定離開後遊戲時鐘會暫停到導頁，包過的 setTimeout 也跟著停，
  // 後端不回應時就永遠等不到逾時（shared/game-runtime.js）。
  const runtime = window.WebGameRuntime;
  const startTimer = runtime ? runtime.nativeSetTimeout : setTimeout;
  const stopTimer = runtime ? runtime.nativeClearTimeout : clearTimeout;
  const controller = new AbortController();
  const timeout = startTimer(() => controller.abort(), SUBMIT_TIMEOUT_MS);

  try {
    const res = window.WebGameApi?.submitSession
      ? await window.WebGameApi.submitSession(payload, { url, player, signal: controller.signal })
      : await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

    const text = await res.text();

    if (!res.ok) {
      const error = new Error(
        `server responded ${res.status}${text ? `: ${text}` : ''}`
      );
      // 讓呼叫端區分暫時送出失敗與永久拒絕。
      error.status = res.status;
      throw error;
    }

    return text;
  } finally {
    // 逾時範圍包含回應本文的讀取，避免收到 headers 後持續等待。
    stopTimer(timeout);
  }
}

/**
 * 每筆成績第一次送出前配一個 submissionId，暫存與重送都沿用它。
 * 回應逾時但伺服器其實已寫入時，重送同一個 id 會被後端認出來，不會多一列。
 * 回傳新物件，不改呼叫端的 payload。
 */
function withSubmissionId(payload) {
  if (!payload || !payload.data || payload.data.submissionId) return payload;
  // UUID 由 shared/api.js 產生（遊戲頁都會先載入它）。
  return { ...payload, data: { ...payload.data, submissionId: window.WebGameApi.uuid() } };
}

function localStore() {
  try {
    return window.localStorage || null;
  } catch (_err) {
    // 隱私模式等情況下，讀取 localStorage 可能拋出錯誤。
    return null;
  }
}

/** 暫存一筆；已經在（內容相同）就不再寫。localStorage 不可用時回傳 false。 */
function keep(key, raw) {
  const storage = localStore();
  if (!storage) return false;
  try {
    if (storage.getItem(key) !== raw) storage.setItem(key, raw);
    return true;
  } catch (_err) {
    return false;
  }
}

function forget(key) {
  try {
    localStore()?.removeItem(key);
  } catch (_err) {
    // 留著也只是下次多送一次，同一個 submissionId 後端只存一列。
  }
}

function markSending(key) {
  sendingHere.add(key);
  try {
    localStore()?.setItem(SENDING_PREFIX + key, String(Date.now()));
  } catch (_err) {
    // 只是少了跨分頁的提示。
  }
}

/** 這一頁還在送（或等票）的標記重新計時：跨分頁看到的「開始送的時間」換成現在。 */
function touchSending(key) {
  if (!sendingHere.has(key)) return;
  try {
    localStore()?.setItem(SENDING_PREFIX + key, String(Date.now()));
  } catch (_err) {
    // 只是少了跨分頁的提示。
  }
}

function unmarkSending(key) {
  sendingHere.delete(key);
  forget(SENDING_PREFIX + key);
}

/** 這筆暫存是不是正在送（這一頁，或別的分頁一分鐘內開始送的）。過期的標記順手刪掉。 */
function isSending(key) {
  if (sendingHere.has(key)) return true;
  let startedAt = null;
  try {
    startedAt = localStore()?.getItem(SENDING_PREFIX + key) ?? null;
  } catch (_err) {
    return false;
  }
  if (startedAt === null) return false;
  const age = Date.now() - Number(startedAt);
  if (age >= 0 && age < SENDING_TTL_MS) return true;
  forget(SENDING_PREFIX + key);
  return false;
}

// 頁面關掉時請求會被中斷：拿掉這一頁的送出標記，下一頁載入時馬上補送，不用等標記過期。
window.addEventListener('pagehide', () => {
  for (const key of sendingHere) forget(SENDING_PREFIX + key);
});

/**
 * POST 至指定端點。送出前先把 payload 暫存於 localStorage，成功才刪掉：
 * 請求還在路上時關掉分頁，成績也已經在這台電腦，等下次開場重送。
 * 送出期間交給 trackSave（shared/leave-confirm.js），直接關分頁或重新整理時繼續跳離開詢問。
 * 附上開局拿的成績開局票（#147，見 shared/api.js）再暫存；開局還沒拿到就先暫存、標記送出中，
 * 限時補拿一次，拿到就更新暫存再送；拿不到就不送、背景繼續補拿（見 keepLateTicket），回傳連不上與 noTicket。補送不拿票。
 * @param {object} payload
 * @param {{url?: string}} [opts]
 * @returns {Promise<{ok: boolean, detail: string, status?: number|null, noTicket?: true}>}
 *   失敗時 status 是 HTTP 狀態碼，連不上或逾時為 null；拿不到這一局的成績票而沒送時 noTicket 為 true（#175）
 */
export async function submitResult(payload, { url = resolveSubmitUrl(), player } = {}) {
  payload = withSubmissionId(payload);
  const api = window.WebGameApi;
  if (typeof api?.attachTicket === 'function') payload = api.attachTicket(payload);
  // 雙人模式可能在同一毫秒送出兩筆資料。加入亂數，避免 key 重複。
  const key = `${PENDING_PREFIX}${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let raw = JSON.stringify(payload);
  const kept = keep(key, raw);
  if (kept) markSending(key);
  // 背景補拿票接手了送出中標記（keepLateTicket）：這裡不拿掉。
  let handedOff = false;
  const sending = (async () => {
    if (!payload.ticket && typeof api?.ensureTicket === 'function') {
      const ticketed = await api.ensureTicket(payload);
      if (!ticketed) {
        handedOff = kept && keepLateTicket(key, raw, payload);
        throw Object.assign(new Error('拿不到成績票，成績先留在這台電腦'), { noTicket: true });
      }
      if (ticketed.ticket) {
        payload = ticketed;
        raw = JSON.stringify(payload);
        keep(key, raw);
      }
    }
    return postPayload(payload, url, player);
  })();
  if (typeof window.trackSave === 'function') {
    try {
      window.trackSave(sending);
    } catch (_err) {
      // 少了離開詢問，成績照樣送。
    }
  }
  try {
    const detail = await sending;
    forget(key);
    return { ok: true, detail };
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    // 已經先暫存；送出途中被清掉（或當時存不進去）就再存一次（帶票的最新內容）。localStorage 不可用時仍回傳原始送出錯誤。
    keep(key, raw);
    const failed = { ok: false, detail: message, status: err && typeof err.status === 'number' ? err.status : null };
    return err && err.noTicket ? { ...failed, noTicket: true } : failed;
  } finally {
    if (kept && !handedOff) unmarkSending(key);
  }
}

/**
 * 存檔時拿不到這一局的成績票（斷線、逾時）就不送：送了後端只會以「缺少成績票」拒收，成績就移到被退回。
 * 背景繼續補拿票（WebGameApi.lateTicket：斷線時隔一陣子再試、網路恢復時馬上試，#175），拿到就補進暫存，
 * 下次補送帶得到（只有產生成績的這一頁拿得到這一局的票）。暫存已經不是當初那筆（例如被刪掉）就不動它。
 * 補拿期間留著送出中標記（重新計時）：別的分頁的補送不會先把沒票的這筆送出去，送了一定被退回。
 * 補拿最久和標記的期限（SENDING_TTL_MS）一樣長：每次重拿前再重新計時，最後幾秒也不會過期。
 * 回傳 true 表示接手了標記，補拿結束時拿掉。
 */
function keepLateTicket(key, raw, payload) {
  const api = window.WebGameApi;
  if (typeof api?.lateTicket !== 'function') return false;
  markSending(key);
  Promise.resolve(api.lateTicket(payload, { beforeTry: () => touchSending(key) })).then((ticketed) => {
    if (!ticketed || !ticketed.ticket) return;
    const storage = localStore();
    try {
      if (storage && storage.getItem(key) === raw) storage.setItem(key, JSON.stringify(ticketed));
    } catch (_err) {
      // 存不進去：下次補送沒有票，後端拒收，移到 dccs_rejected_。
    }
  }, () => { /* lateTicket 不會 reject。 */ }).finally(() => unmarkSending(key));
  return true;
}

/**
 * 給學生看的送出失敗訊息：被後端拒絕時請他告訴老師；拿不到成績票而沒送的（noTicket，#175）不說會補送：
 * 補送不拿票，背景補拿到票之前離開，之後補送一定被退回。其餘（連不上、逾時、5xx、登入失效）說明下次在這台電腦登入時補送
 * （只有這台電腦有這筆暫存；選遊戲頁會列出來給老師看）。
 * 原始錯誤（狀態碼與回應本文）只寫到 console，不顯示在畫面上。
 * @param {{status?: number|null, detail?: string, noTicket?: true}} result submitResult 的失敗結果
 */
export function failureMessage(result) {
  console.error('成績送出失敗：', result && result.detail);
  if (isPermanentRejection(result && result.status)) return '系統沒有收下這筆成績，已先留在這台電腦。請告訴老師。';
  if (result && result.noTicket) return '成績送出失敗，可能是網路不穩，這一局的成績可能存不進系統。已先留在這台電腦，請告訴老師。';
  return '成績送出失敗，可能是網路不穩。已先留在這台電腦，下次在這台電腦登入時補送。';
}

/**
 * 列出目前暫存中、尚未送出的成績。
 * @returns {Array<{key: string, payload: object}>} 依 key 排序（即產生順序）
 */
export function listPendingResults() {
  return collectByPrefix(PENDING_PREFIX);
}

/**
 * 列出 localStorage 中指定前綴的 payload，依 key 排序，即產生順序。
 * @param {string} prefix
 * @returns {Array<{key: string, payload: object}>}
 */
function collectByPrefix(prefix) {
  const found = [];
  let storage;
  try {
    storage = window.localStorage;
    if (!storage) return found;
  } catch (_err) {
    // 隱私模式等情況下，讀取 localStorage 可能拋出錯誤。
    return found;
  }

  const keys = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key && key.startsWith(prefix)) keys.push(key);
  }
  keys.sort();

  for (const key of keys) {
    let payload;
    try {
      payload = JSON.parse(storage.getItem(key));
    } catch (_err) {
      // 刪除已損壞的資料，避免持續累積。
      try {
        storage.removeItem(key);
      } catch (_removeErr) {
        /* 忽略刪除失敗。 */
      }
      continue;
    }
    if (payload && typeof payload === 'object') found.push({ key, payload });
  }

  return found;
}

/**
 * 重送所有暫存成績。成功後刪除資料，失敗時保留原資料供下次重送。
 *
 * 不呼叫 submitResult()，因為該函式每次送出都會新增一筆暫存資料。
 * 重送失敗若再新增資料，會使暫存持續增加。
 *
 * @param {{url?: string}} [opts]
 * @returns {Promise<{attempted: number, sent: number, failed: number,
 *                    rejected: number}>}
 */
async function flushPending({ url = resolveSubmitUrl() } = {}) {
  const pending = listPendingResults();
  let attempted = 0;
  let sent = 0;
  let failed = 0;

  let rejected = 0;

  for (const { key, payload } of pending) {
    if (window.WebGameApi?.sessionPlayer && window.WebGameApi.sessionPlayer(payload) < 0) continue;
    // 正在送（剛暫存的 submitResult，這一頁或別的分頁）：交給它，不另送一次。
    if (isSending(key)) continue;
    attempted += 1;
    // 補送期間也留標記：別的分頁不會同時送，選遊戲頁也不會把它列成待補送。
    markSending(key);
    try {
      await postPayload(payload, url);
      try {
        window.localStorage.removeItem(key);
      } catch (_removeErr) {
        // 送出成功但刪除失敗時，下次會重送。同一個 submissionId 只會存一列。
      }
      sent += 1;
    } catch (err) {
      if (isPermanentRejection(err && err.status)) {
        // 移至 rejected 區，停止重送，並保留資料供人工處理。
        // 若未移出此資料，會阻止後續有效成績送出。
        console.error(
          '成績被伺服器拒絕，已移出待送佇列（需要人工處理）：',
          err.message,
          payload
        );

        try {
          window.localStorage.setItem(
            key.replace(PENDING_PREFIX, REJECTED_PREFIX),
            JSON.stringify(payload)
          );
          window.localStorage.removeItem(key);
        } catch (_moveErr) {
          // 移動失敗時，保留原資料。
        }

        rejected += 1;
        continue;
      }

      // 暫時失敗時，例如斷線或 5xx，保留原資料，並停止本次後續重試。
      failed += 1;
      break;
    } finally {
      unmarkSending(key);
    }
  }

  return { attempted, sent, failed, rejected };
}

/**
 * 列出伺服器永久拒絕且已移出待送佇列的成績，供人工處理。
 * @returns {Array<{key: string, payload: object}>}
 */
export function listRejectedResults() {
  return collectByPrefix(REJECTED_PREFIX);
}

// 雙人模式同時掛載兩個遊戲實例時，共用一次重送，避免重複寫入。
let flushing = null;
export function flushPendingResults(opts) {
  if (!flushing) flushing = flushPending(opts).finally(() => { flushing = null; });
  return flushing;
}
