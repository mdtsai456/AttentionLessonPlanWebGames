// 動物追擊令的動物圖：這位學生的升級清單、換圖，與準心有沒有對到畫面上這張圖。
(function () {
  'use strict';

  // 沒有素材時依序變身的內建動物。
  const DEFAULT_ANIMALS = [
    'assets/animals/rabbit.webp',
    'assets/animals/cat.webp',
    'assets/animals/dog.webp',
    'assets/animals/bird.webp',
  ];
  const TIMEOUT_MS = 5000;

  // 每個 <img> 正在載入的那一次；新的指派取消舊的。
  const elementLoads = new WeakMap();
  // 每個 <img> 對應的素材紀錄器（shared/assets-used.js，#154）。
  const elementTrackers = new WeakMap();

  // 這位玩家（1 或雙人的 2）的動物升級清單。素材由 WebGameApi.fetchAssets（shared/api.js）
  // 用玩家的登入帳號向後端要；沒有素材時用內建動物，只有一張時後面補上內建動物。
  // 查不到素材的原因（逾時、素材服務出錯）記在這位玩家的紀錄器 tracker 上。
  async function fetchAnimals(player, tracker) {
    const { files, fallback } = await window.WebGameApi.fetchAssets('DAT', { player });
    tracker.setFallback(fallback);
    return files.length > 1 ? files : [...files, ...DEFAULT_ANIMALS];
  }

  // 跨來源圖片（素材伺服器的上傳圖）以 CORS 載入，命中遮罩才能用 canvas 讀透明度；
  // 素材伺服器有回 Access-Control-Allow-Origin: *。伺服器不給 CORS 時改用一般載入，
  // 圖片照常顯示，命中判定退回只用中央圓。
  const noCorsSources = new Set();

  function isCrossOrigin(src) {
    if (typeof location === 'undefined' || typeof document === 'undefined') return false;
    try {
      const url = new URL(src, document.baseURI);
      return ['http:', 'https:'].includes(url.protocol) && url.origin !== location.origin;
    } catch {
      return false;
    }
  }

  function corsMode(src) {
    return isCrossOrigin(src) && !noCorsSources.has(src) ? 'anonymous' : null;
  }

  /** 預載一張圖。promise 載好回 src，載不到、逾時或 cancel() 回 fallback。 */
  function startLoad(src, fallback) {
    let cancel;
    const promise = new Promise((resolve) => {
      let image = null;
      let settled = false;
      const detach = () => {
        if (!image) return;
        image.onload = null;
        image.onerror = null;
      };
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        detach();
        resolve(result);
      };
      const attempt = (crossOrigin) => {
        detach();
        image = new Image();
        // crossOrigin 要在 src 之前設定，否則已經以非 CORS 方式開始載入。
        if (crossOrigin) image.crossOrigin = crossOrigin;
        image.onload = () => {
          if (!crossOrigin && isCrossOrigin(src)) noCorsSources.add(src);
          finish(src);
        };
        // CORS 載入失敗（伺服器沒給 CORS 標頭或真的載入失敗）時，再試一次一般載入。
        image.onerror = () => (crossOrigin ? attempt(null) : finish(fallback));
        try {
          image.src = src;
        } catch {
          finish(fallback);
        }
      };
      const timer = setTimeout(() => finish(fallback), TIMEOUT_MS);
      cancel = () => finish(fallback);
      attempt(corsMode(src));
    });
    return { promise, cancel };
  }

  /** 開局前先載好背景、準心這類圖。載不到也照樣開局。 */
  const preload = (src) => startLoad(src, src).promise;

  // 之後這個 <img> 真的換上的圖都記進 tracker；載不到而換成備援圖時，原本那張記成載不到。
  function trackImage(img, tracker) {
    elementTrackers.set(img, tracker);
  }

  /** 載好才換上 src；載不到時換成 fallback。回傳換上的那張。 */
  async function setImage(img, src, fallback = DEFAULT_ANIMALS[0]) {
    elementLoads.get(img)?.cancel();
    const load = startLoad(src, fallback);
    elementLoads.set(img, load);
    const result = await load.promise;
    if (elementLoads.get(img) === load) {
      // 畫面上的 <img> 用與預載相同的 CORS 模式，命中遮罩讀的就是畫面上這張圖。
      const crossOrigin = corsMode(result);
      if ((img.crossOrigin || null) !== crossOrigin) img.crossOrigin = crossOrigin;
      img.src = result;
      elementLoads.delete(img);
      const tracker = elementTrackers.get(img);
      if (tracker) {
        if (result !== src) tracker.markFailed(src);
        tracker.markShown(result);
      }
    }
    return result;
  }

  // 命中遮罩：128×128，與動物框（正方形、object-fit: contain）對齊。
  const MASK_SIZE = 128;
  const MASK_ALPHA = 128; // 與兔子遮罩取樣門檻一致：半透明以上才算動物本體
  const imageMasks = new Map();

  function isBundledRabbit(img) {
    return img.src === new URL(DEFAULT_ANIMALS[0], document.baseURI).href;
  }

  // 由目前顯示的圖片透明度建立遮罩；跨來源未授權（canvas 被汙染）或尚未載入時回傳 null。
  function imageHitMask(img) {
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) return null;
    // 同一網址以 CORS／非 CORS 載入時讀得到的像素不同，快取分開。
    const src = `${img.crossOrigin || ''} ${img.currentSrc || img.src}`;
    if (imageMasks.has(src)) return imageMasks.get(src);
    let mask = null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = MASK_SIZE;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const scale = Math.min(MASK_SIZE / img.naturalWidth, MASK_SIZE / img.naturalHeight);
      const width = img.naturalWidth * scale;
      const height = img.naturalHeight * scale;
      ctx.drawImage(img, (MASK_SIZE - width) / 2, (MASK_SIZE - height) / 2, width, height);
      const pixels = ctx.getImageData(0, 0, MASK_SIZE, MASK_SIZE).data;
      mask = new Uint8Array(MASK_SIZE * MASK_SIZE);
      for (let i = 0; i < mask.length; i++) mask[i] = pixels[i * 4 + 3] >= MASK_ALPHA ? 1 : 0;
    } catch {
      mask = null;
    }
    imageMasks.set(src, mask);
    return mask;
  }

  // 準心是否在動物上：中央圓一律算命中；圓外依「目前顯示的圖片」的遮罩判定。
  // 內建兔子用預先取樣的 RABBIT_HIT_MASK；其他圖片讀不到透明度時只用中央圓，不退回兔子形狀。
  function isOnAnimal(field, animal, image, aim) {
    const fieldRect = field.getBoundingClientRect();
    const aimX = fieldRect.left + aim.x / 100 * fieldRect.width;
    const aimY = fieldRect.top + aim.y / 100 * fieldRect.height;
    const animalRect = animal.getBoundingClientRect();
    if (animalRect.width && animalRect.height) {
      const radius = Math.min(animalRect.width, animalRect.height) * 0.36;
      const centerX = animalRect.left + animalRect.width / 2;
      const centerY = animalRect.top + animalRect.height / 2;
      if (Math.hypot(aimX - centerX, aimY - centerY) <= radius) return true;
    }
    const rect = image.getBoundingClientRect();
    const size = Math.min(rect.width, rect.height);
    if (!size) return false;
    const left = rect.left + (rect.width - size) / 2;
    const top = rect.top + (rect.height - size) / 2;
    const x = Math.floor((aimX - left) / size * MASK_SIZE);
    const y = Math.floor((aimY - top) / size * MASK_SIZE);
    if (x < 0 || y < 0 || x >= MASK_SIZE || y >= MASK_SIZE) return false;
    if (isBundledRabbit(image)) {
      return typeof RABBIT_HIT_MASK !== 'undefined' && RABBIT_HIT_MASK[y][x] === '1';
    }
    const mask = imageHitMask(image);
    return Boolean(mask && mask[y * MASK_SIZE + x]);
  }

  window.DatAssets = { fetchAnimals, preload, setImage, trackImage, isOnAnimal };
})();
