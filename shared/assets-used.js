/**
 * 記下這一局學生實際看到的素材圖，隨成績送出（data.assets → 後端 assets_used，#154）。
 * 動物追擊令與漂浮泡泡共用；classic script 與 ES module 的副作用 import 都能載入。
 *
 * 快照格式：{ shown: [...], fallback: null | 'asset-timeout' | 'asset-unavailable' | 'image-failed', failed?: [...] }
 * - shown：依出現順序、不重複。上傳的圖記網址最後一段（解碼），內建圖片記 builtin: 加檔名。
 * - fallback：素材清單查不到（逾時、素材服務出錯）優先；否則有上傳圖載不到就是 image-failed；
 *   老師沒上傳是 null。
 * - failed：載不到而換成內建圖片的上傳圖，空的就不帶。
 * 呼叫端傳設定裡的原始字串（內建圖片是相對路徑），不要傳 img.src：瀏覽器會把它補成完整網址。
 */
(function (global) {
  // 後端 assets_used.py 的上限：超過整份紀錄會被存成 NULL，所以這裡先截。
  const MAX_NAMES = 50;
  const MAX_NAME_LENGTH = 255;

  function decode(name) {
    try {
      return decodeURIComponent(name);
    } catch (_err) {
      return name;
    }
  }

  function uploadUrl(src) {
    if (typeof src !== 'string' || !src) return null;
    try {
      const url = new URL(src);
      return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
    } catch (_err) {
      return null;
    }
  }

  function lastSegment(path) {
    const parts = path.split('/');
    return parts[parts.length - 1];
  }

  function assetName(src) {
    if (typeof src !== 'string' || !src) return '';
    const url = uploadUrl(src);
    const name = url
      ? decode(lastSegment(url.pathname)) || url.href
      : `builtin:${decode(lastSegment(src.split(/[?#]/)[0]))}`;
    // 照字元（code point）截斷：照 UTF-16 切會切出半個 emoji，後端存不進去。
    return Array.from(name).slice(0, MAX_NAME_LENGTH).join('');
  }

  function addOnce(list, name) {
    if (name && !list.includes(name) && list.length < MAX_NAMES) list.push(name);
  }

  function createTracker() {
    let shown = [];
    const failed = [];
    let listFallback = null;

    return {
      /** 素材清單層級的原因（asset-timeout、asset-unavailable）；只記第一個。 */
      setFallback(reason) {
        if (!listFallback && reason) listFallback = reason;
      },
      markShown(src) {
        addOnce(shown, assetName(src));
      },
      /** 上傳的圖載不到、換成內建圖片。內建圖片本身載不到不算（沒有更後面的備案）。 */
      markFailed(src) {
        if (uploadUrl(src)) addOnce(failed, assetName(src));
      },
      /** 新的一局：只清看過的圖。素材清單只在進遊戲時查一次，原因與載不到的圖整場都成立。 */
      startRound() {
        shown = [];
      },
      snapshot() {
        const snapshot = {
          shown: shown.slice(),
          fallback: listFallback || (failed.length ? 'image-failed' : null),
        };
        if (failed.length) snapshot.failed = failed.slice();
        return snapshot;
      },
    };
  }

  global.WebGameAssetsUsed = { createTracker, assetName };
})(globalThis);
