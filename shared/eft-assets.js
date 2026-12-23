export const ASSET_EMPTY_BUBBLE = 'assets/arrow/空泡泡.webp';
export const ASSET_TARGET_BUBBLE = 'assets/arrow/目標泡泡.webp';
export const ASSET_OPPOSITE_HINT = 'assets/arrow/反向提示.webp';

export const DEFAULT_ARROW_STYLE = Object.freeze([
    'assets/arrow/箭頭00.webp',
    'assets/arrow/箭頭01.webp',
    'assets/arrow/箭頭02.webp',
    'assets/arrow/箭頭03.webp',
]);

// 素材 API 或圖片卡住時最多等 5 秒（同 shared/dat-assets.js），之後改用內建箭頭。
const ASSET_TIMEOUT_MS = 5000;
const arrowAssetRequests = new Map();

function defaultArrowAssets() {
    return [...DEFAULT_ARROW_STYLE];
}

// 每位玩家只查一次：{ arrows, fallback }。fallback 是查不到素材的原因（記進成績，#154）。
function requestArrowAssets(player) {
    const cachedRequest = arrowAssetRequests.get(player);
    if (cachedRequest) return cachedRequest;

    const request = (async () => {
        try {
            const { files, fallback } = await globalThis.WebGameApi.fetchAssets('EFT', { player, timeoutMs: ASSET_TIMEOUT_MS });
            return { arrows: files.length ? [DEFAULT_ARROW_STYLE[0], ...files] : defaultArrowAssets(), fallback };
        } catch {
            return { arrows: defaultArrowAssets(), fallback: 'asset-unavailable' };
        }
    })();

    arrowAssetRequests.set(player, request);
    return request;
}

/**
 * 這位玩家（1，或雙人的第二位 2）的箭頭：第一個固定是內建箭頭，後面接老師上傳的圖。
 * 素材由 WebGameApi.fetchAssets（shared/api.js）用玩家的登入帳號向後端要，回傳完整網址。
 */
export async function getArrowAssets(player = 1) {
    return (await requestArrowAssets(player)).arrows;
}

export function getArrowPlaceholderPath(index, arrowAssets = DEFAULT_ARROW_STYLE) {
    const assets = arrowAssets.length ? arrowAssets : DEFAULT_ARROW_STYLE;
    return assets[index % assets.length];
}

export async function getEftAssetPaths({ backgroundAssets = [], player = 1, arrowAssets } = {}) {
    const availableArrowAssets = arrowAssets || await getArrowAssets(player);
    const paths = [
        ...backgroundAssets,
        ASSET_EMPTY_BUBBLE,
        ASSET_TARGET_BUBBLE,
        ASSET_OPPOSITE_HINT,
        ...availableArrowAssets,
    ];

    return [...new Set(paths)];
}

// 載入失敗會 reject；超過時間也 reject，並標記 timedOut。
function preloadImage(src) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        const finish = (callback, value) => {
            clearTimeout(timer);
            image.onload = null;
            image.onerror = null;
            callback(value);
        };
        const timer = setTimeout(() => {
            finish(reject, Object.assign(new Error(`圖片載入逾時：${src}`), { timedOut: true }));
        }, ASSET_TIMEOUT_MS);
        image.onload = () => finish(resolve);
        image.onerror = () => finish(reject, new Error(`圖片載入失敗：${src}`));
        image.src = src;
    });
}

// 沒有載入畫面可用時（例如單元測試）的舊做法：本機圖只是慢就不擋，真的載入失敗才 reject。
async function preloadLocalImage(src) {
    try {
        await preloadImage(src);
    } catch (error) {
        if (!error.timedOut) throw error;
        console.warn(error.message);
    }
}

/**
 * 決定每個位置用哪張箭頭：素材 API 上傳的圖 5 秒內載得到就用它，否則換成內建箭頭。
 * 內建箭頭不在這裡等，交給 waitForEftImages 一起等到載完。
 * 回傳 { arrows, fallback, failed }：fallback 是查不到素材的原因，failed 是換成內建箭頭的上傳圖
 * （交給玩家的 setArrowAssets，記進成績，#154）。
 */
export async function resolveArrowAssetsWithReport(player = 1) {
    const { arrows: requested, fallback } = await requestArrowAssets(player);
    const arrows = await Promise.all(requested.map(async (src, index) => {
        const placeholder = getArrowPlaceholderPath(index);
        if (src === placeholder) return src;
        try {
            await preloadImage(src);
            return src;
        } catch {
            return placeholder;
        }
    }));
    const failed = requested.filter((src, index) => arrows[index] !== src);
    return { arrows, fallback, failed };
}

export async function resolveArrowAssets(player = 1) {
    return (await resolveArrowAssetsWithReport(player)).arrows;
}

/**
 * 等遊戲要用的圖全部載完。有 shared/image-wait.js 時顯示載入畫面，慢也一直等，
 * 不會在泡泡、箭頭還沒出現時就開始計時；載入失敗會 reject，畫面上有「重新載入」。
 * @param {string[] | Promise<string[]>} paths
 */
export async function waitForEftImages(paths, { zIndex = 205 } = {}) {
    const imageWait = globalThis.WebGameImageWait;
    if (imageWait) {
        await imageWait.waitFor(paths, { zIndex });
        return;
    }
    await Promise.all((await paths).map((src) => preloadLocalImage(src)));
}

// 回傳 resolveArrowAssetsWithReport 的 { arrows, fallback, failed }。
export async function preloadEftAssets(options = {}) {
    const reportReady = resolveArrowAssetsWithReport(options.player);
    const pathsReady = reportReady.then(({ arrows }) => getEftAssetPaths({ ...options, arrowAssets: arrows }));
    await waitForEftImages(pathsReady, options);
    return reportReady;
}
