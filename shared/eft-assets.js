// 漂浮泡泡的圖：內建的泡泡與箭頭，與老師上傳的箭頭。路徑相對於載入它的頁面（EFT/）。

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
const IMAGE_TIMEOUT_MS = 5000;

/** 第 index 階的箭頭；箭頭比較少時從頭輪流。 */
export function arrowAt(arrows, index) {
    return arrows[index % arrows.length];
}

// 5 秒內載得到才算成功；其餘都 reject。
function loadImage(src) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        const timer = setTimeout(() => reject(new Error(`圖片載入逾時：${src}`)), IMAGE_TIMEOUT_MS);
        image.onload = () => { clearTimeout(timer); resolve(); };
        image.onerror = () => { clearTimeout(timer); reject(new Error(`圖片載入失敗：${src}`)); };
        image.src = src;
    });
}

/**
 * 這位玩家（1，或雙人的第二位 2）的箭頭：第一個固定是內建箭頭，後面接老師上傳的圖；沒有上傳就是整組內建箭頭。
 * 素材由 WebGameApi.fetchAssets（shared/api.js）用玩家的登入帳號向後端要，回傳完整網址。
 * 上傳的圖 5 秒內載不到就換成內建箭頭。內建箭頭不在這裡等，交給 preloadEftAssets 一起等到載完。
 * 回傳 { arrows, fallback, failed }：fallback 是查不到素材的原因，failed 是換掉的上傳圖
 * （交給玩家的 setArrowAssets，記進成績，#154）。
 */
export async function loadArrows(player) {
    const { files, fallback } = await window.WebGameApi.fetchAssets('EFT', { player });
    if (!files.length) return { arrows: [...DEFAULT_ARROW_STYLE], fallback, failed: [] };

    const uploads = await Promise.all(files.map((src, index) => loadImage(src)
        .then(() => src, () => arrowAt(DEFAULT_ARROW_STYLE, index + 1))));
    return {
        arrows: [DEFAULT_ARROW_STYLE[0], ...uploads],
        fallback,
        failed: files.filter((src, index) => uploads[index] !== src),
    };
}

/**
 * 等這幾位玩家要用的圖（加上頁面自己的 extraPaths）全部載完，顯示載入畫面，慢也一直等，
 * 不會在泡泡、箭頭還沒出現時就開始計時；載入失敗會 reject，畫面上有「重新載入」。
 * 依序回傳每位玩家的 loadArrows 結果。
 */
export async function preloadEftAssets(players, extraPaths = []) {
    const reports = Promise.all(players.map(loadArrows));
    // 一定用得到的內建圖現在就開始下載，不必等素材清單回來。
    const always = [...extraPaths, ASSET_EMPTY_BUBBLE, ASSET_TARGET_BUBBLE, ASSET_OPPOSITE_HINT, DEFAULT_ARROW_STYLE[0]];
    for (const src of always) new Image().src = src;
    const paths = reports.then((list) => [...new Set([...always, ...list.flatMap(({ arrows }) => arrows)])]);
    // 蓋住過關畫面（200）、在離開鈕（210）下面，載入時仍按得到離開。
    await window.WebGameImageWait.waitFor(paths, { zIndex: 205 });
    return reports;
}
