// 讀 manifest，並等它列的圖片全部載完。素材網址皆相對於 assetBase。
// 圖片的等待畫面、重試與錯誤畫面五款遊戲共用（shared/image-wait.js）：慢就一直等，載入失敗才顯示「重新載入」。

// manifest 是 fetch：連線停住時永遠不會結束，所以要逾時，失敗再試一次。
export const MANIFEST_TIMEOUT_MS = 10000;
export const RETRIES = 1;

export async function loadManifest(url, options = {}) {
  const timeoutMs = options.timeoutMs ?? MANIFEST_TIMEOUT_MS;
  const retries = options.retries ?? RETRIES;
  let lastError;
  for (let tryIndex = 0; tryIndex <= retries; tryIndex += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(String(res.status));
      return await res.json();
    } catch (error) {
      lastError = new Error(`loadManifest: failed to fetch ${url} (${controller.signal.aborted ? 'timed out' : error.message})`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/** 列出 manifest 中所有要預載的圖片：背景、shapes 與各 categories 的 images。 */
export function listImages(manifest) {
  const list = [];
  if (manifest.backgrounds) {
    for (const [id, src] of Object.entries(manifest.backgrounds)) list.push({ id, src });
  }
  if (Array.isArray(manifest.shapes)) {
    for (const shape of manifest.shapes) list.push({ id: shape.id, src: shape.src });
  }
  if (Array.isArray(manifest.categories)) {
    for (const category of manifest.categories) {
      for (const image of category.images) list.push({ id: image.id, src: image.src });
    }
  }
  return list;
}

/**
 * 讀 manifest 並等所有圖片載完，期間顯示共用的等待畫面；讀不到或圖片載入失敗時畫面改成錯誤訊息並 reject。
 * @param {string | URL} assetBase manifest.json 與素材相對路徑的基準網址
 * @param {{ zIndex: number }} options 等待畫面的層級
 * @returns {Promise<{ manifest: object, images: Map<string, HTMLImageElement> }>} images：id → 載好的圖
 */
export async function loadAssets(assetBase, { zIndex }) {
  const manifestReady = loadManifest(new URL('manifest.json', assetBase).href);
  const entries = manifestReady.then((manifest) => listImages(manifest)
    .map(({ id, src }) => [id, new URL(src, assetBase).href]));
  const loaded = await window.WebGameImageWait.waitFor([entries.then((list) => list.map(([, url]) => url))], { zIndex });
  const images = new Map((await entries).map(([id, url]) => [id, loaded.get(url)]));
  // 先解碼，第一次畫到賽道上時不卡。不等它：分頁不可見時 decode() 可能一直不結束。
  for (const image of images.values()) image.decode().catch(() => {});
  return { manifest: await manifestReady, images };
}
