// 除錯參數（?sessionSeconds=、?seed=）僅供開發驗收，只在本機開發時生效。
// 正式站忽略它們：改了場次長度或題目順序，成績照樣會送出（#55）。
// 縮短場次仍會送出成績，啟用時須顯示警告。

const MIN_SECONDS = 5;
const MAX_SECONDS = 3600;

// 本機開發的主機名稱。location.hostname 的 IPv6 會帶方括號（[::1]）。
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * 是否為本機開發（localhost、127.0.0.1、[::1]）。
 * @param {string} [hostname] 預設使用目前網址的主機名稱
 * @returns {boolean}
 */
export function isLocalDevHost(hostname) {
  const host = hostname === undefined ? window.location.hostname : hostname;
  return LOCAL_DEV_HOSTS.has(String(host).toLowerCase());
}

/**
 * 讀取除錯參數的原始字串。不是本機開發時一律回傳 null（並提醒已忽略）。
 * @param {string} name
 * @param {string} [search]
 * @param {string} [hostname]
 * @returns {string | null}
 */
function readDebugParam(name, search, hostname) {
  const raw =
    new URLSearchParams(
      search === undefined ? window.location.search : search
    ).get(name);

  if (raw === null) return null;

  if (!isLocalDevHost(hostname)) {
    console.warn(`${name} 只在本機開發時生效，已忽略：${raw}`);
    return null;
  }

  return raw;
}

/**
 * 讀取 ?sessionSeconds=。未提供、無效或不是本機開發時，回傳 null。
 * @param {string} [search] 預設使用目前網址的 query string
 * @param {string} [hostname] 預設使用目前網址的主機名稱
 * @returns {number | null}
 */
export function readSessionSecondsOverride(search, hostname) {
  const raw = readDebugParam('sessionSeconds', search, hostname);

  if (raw === null || raw.trim() === '') return null;

  const seconds = Number(raw);

  if (!Number.isFinite(seconds) || seconds <= 0) {
    console.warn(`sessionSeconds 不是正數，已忽略：${raw}`);
    return null;
  }

  if (seconds < MIN_SECONDS || seconds > MAX_SECONDS) {
    console.warn(
      `sessionSeconds 必須介於 ${MIN_SECONDS}–${MAX_SECONDS} 秒，已忽略：${raw}`
    );
    return null;
  }

  return seconds;
}

/**
 * 讀取 ?seed=（固定亂數）。未提供、不是數字或不是本機開發時，回傳 undefined。
 * @param {string} [search] 預設使用目前網址的 query string
 * @param {string} [hostname] 預設使用目前網址的主機名稱
 * @returns {number | undefined}
 */
export function readSeedOverride(search, hostname) {
  const raw = readDebugParam('seed', search, hostname);
  if (raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isNaN(n) ? undefined : n;
}

/**
 * 顯示非標準場次長度警告；重複呼叫不會新增標記。
 * @param {number} seconds
 */
export function markDebugSession(seconds) {
  const EXISTING_ID = 'dccs-debug-badge';
  if (document.getElementById(EXISTING_ID)) return;

  console.warn(
    `[除錯] 本場長度已改為 ${seconds} 秒（正常為 360 秒）。成績仍會照常送出，` +
      '請勿用於正式施測。'
  );

  const badge = document.createElement('div');
  badge.id = EXISTING_ID;
  badge.textContent = `除錯模式：本場 ${seconds} 秒，請勿用於正式施測`;
  badge.style.cssText = [
    'position: fixed',
    'top: 0',
    'left: 0',
    'right: 0',
    'z-index: 2147483647',
    'padding: 6px 12px',
    'background: #b3261e',
    'color: #fff',
    'font: 700 14px/1.4 -apple-system, "Noto Sans TC", sans-serif',
    'letter-spacing: 0.04em',
    'text-align: center',
    'pointer-events: none',
  ].join(';');

  document.body.appendChild(badge);
}
