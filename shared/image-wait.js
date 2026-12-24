// 遊戲開局前等圖片全部載完，期間蓋一層「圖片載入中」畫面，計時要等這裡結束才開始。
// 圖片慢不會中斷：一直等下去，超過 SLOW_AFTER_MS 才多顯示「重新載入」讓老師可以手動重來。
// 連線卡住（STALL_AFTER_MS 內一張都沒載完）或載入失敗（onerror）會自動重試，每張圖共 RETRIES 次，
// 都失敗才顯示錯誤與「重新載入」。重試用同一個網址，所以這裡載好的就是頁面之後要顯示的那一張。
// 用法：await window.WebGameImageWait.waitFor(['a.webp', 'b.webp'], { zIndex: 205 })
// 五款遊戲開局都走這裡；老師上傳的圖與遊戲進行中才換的圖各遊戲另有備援，不在這裡等。
//
// 開局的圖只能由這裡發請求：HTML 的 <img src> 與 CSS 的 url() 不要直接引用，否則頁面自己那次請求失敗
// 就缺圖，卡住的請求也因為還有別人在用而放不掉。CSS 寫在 .webgame-images-ready 底下（載完才加在 <html>），
// <img> 等 waitFor 回來再設 src。
(function (global) {
  // game-runtime.js 會換掉 setTimeout，暫停遊戲時計時器也跟著停；這裡要用原生的。
  const later = (fn, ms) => global.WebGameTimers.setTimeout(fn, ms);
  const cancel = (id) => global.WebGameTimers.clearTimeout(id);
  // 每張圖自動重試幾次（失敗與卡住合計）、失敗後隔多久重試；開始等多久算慢；多久沒有任何一張載完算卡住。
  const RETRIES = 2;
  const RETRY_DELAY_MS = 1000;
  const SLOW_AFTER_MS = 15000;
  const STALL_AFTER_MS = 15000;
  // 過關、中場與賽道攔截提示畫面的背景（stage-clear.css 等）。只是裝飾，載不到畫面剩底色，所以不擋開局。
  const BACKDROP = '../Home/img/HomeBack.webp';
  let backdrop = null;

  const STYLE_ID = 'webgame-image-wait-style';
  const CSS = `
.webgame-image-wait{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(255,255,255,.55);font-family:inherit}
.webgame-image-wait-card{min-width:260px;max-width:min(90vw,420px);padding:24px 32px;border-radius:20px;background:#fffdf6;box-shadow:0 10px 30px rgba(0,0,0,.18);text-align:center;color:#3b3b3b}
.webgame-image-wait-title{margin:0 0 8px;font-size:1.6rem;font-weight:800;color:#3f8f3a}
.webgame-image-wait-text{margin:0;font-size:1rem;line-height:1.6;white-space:pre-line}
.webgame-image-wait-actions{display:flex;gap:12px;justify-content:center;margin-top:16px}
.webgame-image-wait-actions[hidden]{display:none}
.webgame-image-wait-actions button{min-height:var(--tap,44px);border:0;border-radius:999px;padding:10px 22px;font:inherit;font-weight:800;cursor:pointer}
.webgame-image-wait-reload{background:#f5a33c;color:#4a3b2a}
.webgame-image-wait-back{background:#e6ded0;color:#4a3b2a}
`;

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  function createOverlay(zIndex) {
    ensureStyle();
    const overlay = document.createElement('div');
    overlay.className = 'webgame-image-wait';
    overlay.style.zIndex = String(zIndex);
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    overlay.innerHTML = `
      <div class="webgame-image-wait-card">
        <p class="webgame-image-wait-title">載入中…</p>
        <p class="webgame-image-wait-text"></p>
        <div class="webgame-image-wait-actions" hidden>
          <button type="button" class="webgame-image-wait-reload">重新載入</button>
          <button type="button" class="webgame-image-wait-back">返回選遊戲</button>
        </div>
      </div>`;
    const title = overlay.querySelector('.webgame-image-wait-title');
    const text = overlay.querySelector('.webgame-image-wait-text');
    const actions = overlay.querySelector('.webgame-image-wait-actions');
    const reload = overlay.querySelector('.webgame-image-wait-reload');
    reload.addEventListener('click', () => {
      global.location.reload();
    });
    overlay.querySelector('.webgame-image-wait-back').addEventListener('click', () => {
      // 還沒開局，沒有成績要送，直接回選遊戲頁。
      global.leaveTo('../Select/index.html');
    });
    document.body.appendChild(overlay);
    return {
      setText(value) { text.textContent = value; },
      showActions() { actions.hidden = false; },
      /** 錯誤畫面：只剩重來一條路，焦點放上去，只用鍵盤也能直接按 Enter。 */
      showError(message) {
        title.textContent = '發生錯誤';
        text.textContent = message;
        actions.hidden = false;
        reload.focus();
      },
      remove() { overlay.remove(); },
    };
  }

  /**
   * 載入一張圖。回傳 { done, retry }：done 在圖載完時 resolve；
   * 請求失敗（onerror）隔一下自動再試，試完 RETRIES 次還是失敗才 reject。
   * retry() 給 waitFor 在連線卡住時呼叫，和失敗重試共用次數。
   * 重試都是放掉目前的請求、用同一個網址再要一次：卡住的連線放掉才會真的中斷，瀏覽器才會另開一條。
   */
  function loadOne(src) {
    let retries = 0;
    let image = null; // 目前這次請求；排定重試、還沒發出時是 null
    let finished = false;
    let settle;
    const done = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    function request() {
      const current = new Image();
      image = current;
      current.onload = () => {
        finished = true;
        settle.resolve(current);
      };
      current.onerror = () => {
        if (retry(RETRY_DELAY_MS)) return;
        finished = true;
        settle.reject(new Error(`圖片載入失敗：${src}`));
      };
      current.src = src;
    }
    function retry(delayMs = 0) {
      if (finished || !image || retries >= RETRIES) return false;
      retries += 1;
      image.onload = null;
      image.onerror = null;
      image.removeAttribute('src');
      image = null;
      later(request, delayMs);
      return true;
    }
    request();
    return { done, retry };
  }

  /**
   * 等 sources 全部載完才 resolve。期間顯示載入畫面與進度；載入失敗時畫面改成錯誤訊息並 reject。
   * @param {Array<string | Promise<string[]>>} sources 圖片網址；Promise 是晚一點才知道的圖
   *   （例如要先問素材 API 用哪些箭頭），或開局前還要等的別件事（回空陣列）。已經知道的先開始下載。
   * @param {{ zIndex?: number, afterLoad?: () => Promise<unknown> }} [options]
   *   afterLoad：圖都載完後、收起載入畫面前還要等的事（例如把老師上傳的圖換上畫面）。
   * @returns {Promise<Map<string, HTMLImageElement>>} 網址 → 載好的圖（要畫到 canvas 的遊戲直接拿來用）。
   */
  async function waitFor(sources, { zIndex = 205, afterLoad } = {}) {
    const overlay = createOverlay(zIndex);
    const loaders = new Map(); // 網址 → loadOne() 的結果
    let listed = false; // 晚一點才知道的圖也列進來了，總張數才準
    let loaded = 0;
    let failed = false;
    let imageFailed = false;
    let slow = false;
    const render = () => overlay.setText(
      (listed ? `正在載入圖片…（${loaded}／${loaders.size}）` : '正在準備遊戲圖片…')
      + (slow ? '\n網路比較慢，請再稍等一下。' : '')
    );
    render();

    // 太久沒載完：繼續等，但讓老師可以選擇重新載入或先回選遊戲頁。
    const slowTimer = later(() => {
      if (failed) return;
      slow = true;
      render();
      overlay.showActions();
    }, SLOW_AFTER_MS);

    // 從單張圖分不出「慢」和「卡住」，所以看整體：還有圖陸續載完就只是慢，不打斷下載到一半的圖；
    // STALL_AFTER_MS 內一張都沒載完才當成卡住，還沒載完的圖各重試一次。每載完一張重新起算。
    let stallTimer;
    const watchStall = () => {
      cancel(stallTimer);
      stallTimer = later(() => {
        loaders.forEach((loader) => loader.retry());
        watchStall();
      }, STALL_AFTER_MS);
    };

    const add = (src) => {
      if (!src || loaders.has(src)) return;
      const loader = loadOne(src);
      loaders.set(src, loader);
      loader.done.then(() => {
        loaded += 1;
        // 有一張已確定失敗時不再更新進度（免得蓋掉錯誤訊息），也不再重試。
        if (failed) return;
        watchStall();
        render();
      }, () => { imageFailed = true; });
    };
    const all = () => Promise.all([...loaders.values()].map(({ done }) => done));

    let images;
    try {
      sources.filter((source) => typeof source === 'string').forEach(add);
      watchStall();
      const late = Promise.all(sources.filter((source) => typeof source !== 'string')).then((lists) => {
        lists.flat().forEach(add);
        listed = true;
        render();
      });
      // 已經知道的圖有一張確定失敗就不必等清單。
      await Promise.all([late, all()]);
      images = await all();
      cancel(stallTimer);
      await afterLoad?.();
    } catch (error) {
      failed = true;
      cancel(slowTimer);
      cancel(stallTimer);
      // 不是圖片的問題（例如關卡資料讀不到、內容不對）就不說是圖片。讀不到也可能只是斷網，所以一樣先請學生確認網路。
      overlay.showError(imageFailed
        ? '圖片載入失敗，請確認網路連線後按「重新載入」。'
        : '遊戲資料載入失敗，請確認網路連線後按「重新載入」。\n還是不行就先返回選遊戲，並告訴老師。');
      throw error;
    }
    cancel(slowTimer);
    // 開局的圖都好了才抓過關畫面的背景，不和它們搶頻寬；第一次過關時才不會只看到底色
    // （賽道攔截一開局的提示畫面就用到，那裡沒有提早的效果）。
    // 失敗照樣重試，還是抓不到就算了（畫面只剩底色）。留著這張圖，瀏覽器才不會把它丟掉。
    backdrop ??= loadOne(BACKDROP).done.catch(() => null);
    document.documentElement.classList.add('webgame-images-ready');
    overlay.remove();
    return new Map([...loaders.keys()].map((src, index) => [src, images[index]]));
  }

  global.WebGameImageWait = Object.freeze({ waitFor });
})(window);
