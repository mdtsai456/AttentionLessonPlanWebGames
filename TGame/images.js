// 勇闖迷宮的圖片：預先載入，與左右兩邊的物品圖。物品沒有圖檔、或來不及載好時，改用寫著名稱的文字卡。

const ITEM_MAX_WAIT_MS = 300;
const RETRY_DELAY_MS = 1000;

const itemSrc = (id) => `img/items/${encodeURIComponent(id)}.webp`; // 設定編碼，避免中文檔名錯誤。

// 保留已預載的 Image 物件，避免 GC 回收後重新下載與解碼。
const preloaded = new Map();
// 上一次預載載不到圖的物品，直接用文字卡，不讓題目等一張多半載不到的圖。
const missingItems = new Set();

/** 下載並解碼一張圖。回傳 Promise<boolean>：載不到時是 false，不會 reject。 */
function preloadImage(src) {
  if (!preloaded.has(src)) {
    const image = new Image();
    image.src = src;
    const ready = image.decode().then(() => true, () => image.complete && image.naturalWidth > 0).then((ok) => {
      // 載不到的不留著：可能只是網路一時不穩，下次預載再試。
      if (!ok) preloaded.delete(src);
      return ok;
    });
    preloaded.set(src, { image, ready });
  }
  return preloaded.get(src).ready;
}

export const preloadImages = (sources) => Promise.all(sources.map(preloadImage));

/**
 * 預載這幾個物品的圖，都有結果才 resolve；載不到的記下來，出題時直接用文字卡。
 * retries：載不到時隔 RETRY_DELAY_MS 再試幾次。開局前時鐘還沒跑，可以多等一下（網路一時不穩就不必用文字卡）；
 * 遊戲進行中不重試。
 */
export function preloadItems(ids, retries = 0) {
  return Promise.all(ids.map(async (id) => {
    let loaded = await preloadImage(itemSrc(id));
    for (let attempt = 0; !loaded && attempt < retries; attempt += 1) {
      await new Promise((resolve) => { window.WebGameTimers.setTimeout(resolve, RETRY_DELAY_MS); });
      loaded = await preloadImage(itemSrc(id));
    }
    if (loaded) missingItems.delete(id);
    else missingItems.add(id);
  }));
}

/**
 * 把 images 換成 ids 這幾個物品，全部看得到才回 true。解碼失敗或超過 300 毫秒的那張改用文字卡，
 * 免得顯示空白或上一題的圖。等待期間題目又換了（isCurrent() 為 false）就不再動圖片，回 false。
 */
export async function showItems(images, ids, isCurrent) {
  const decoded = new Set();
  const decode = async (image) => {
    try {
      await image.decode();
      decoded.add(image);
    } catch { /* 載不到，或等待期間換成別張 */ }
  };
  images.forEach((image, index) => {
    const id = ids[index];
    image.alt = id;
    image.src = missingItems.has(id) ? labelCard(id) : itemSrc(id);
  });
  await Promise.race([
    Promise.all(images.map(decode)),
    new Promise((resolve) => { setTimeout(resolve, ITEM_MAX_WAIT_MS); }),
  ]);
  if (!isCurrent()) return false;
  await Promise.all(images.filter((image) => !decoded.has(image)).map((image) => {
    image.src = labelCard(image.alt);
    return decode(image);
  }));
  return isCurrent();
}

function xmlEscape(text) {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

function labelCard(text) {
  const chars = Array.from(text);
  const half = Math.ceil(chars.length / 2);
  const lines =
    chars.length > 3
      ? [chars.slice(0, half).join(""), chars.slice(half).join("")]
      : [text];
  const longest = Math.max(...lines.map((line) => Array.from(line).length));
  const size = Math.min(72, Math.floor(168 / longest));
  const lineHeight = size * 1.2;
  const firstY = 100 - ((lines.length - 1) * lineHeight) / 2;
  const tspans = lines
    .map(
      (line, index) =>
        `<text x="100" y="${firstY + index * lineHeight}" text-anchor="middle" dominant-baseline="central" font-size="${size}" font-weight="800" fill="#2f5d3a" font-family="'Microsoft JhengHei','Noto Sans TC','PingFang TC',sans-serif">${xmlEscape(line)}</text>`
    )
    .join("");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">` +
    `<rect x="6" y="6" width="188" height="188" rx="36" fill="#fff" stroke="#57b8e8" stroke-width="8"/>` +
    tspans +
    `</svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}
