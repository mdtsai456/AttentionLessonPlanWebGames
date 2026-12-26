// 先把下一頁要用的檔案抓進瀏覽器快取，按下去就不必再等下載：登入頁抓選遊戲頁，選遊戲頁抓說明頁，
// 說明頁抓這款遊戲。只下載、不執行；這一頁能用了、瀏覽器閒下來才開始，不和眼前的畫面搶頻寬。
//   WebGamePrefetch.page('../Select/index.html');
//
// 要抓什麼直接讀那一頁的 HTML（樣式、腳本、data-imports、data-images），不另外維護一份清單。
// 使用時瀏覽器照樣先問伺服器有沒有新版（網址帶版號或雜湊的除外），省下的是檔案本身，不會因為預抓而用到舊版。
(function (global) {
  const { document } = global;
  const requested = new Set();
  const pages = new Set();

  // force-cache：快取裡有就算數，不管新不新，不發請求；沒有才下載。不能用 <link rel="prefetch">：它會替已經有的
  // 檔案再問一次伺服器，問到一半就換頁的話，Chrome 會把那份快取丟掉，下一頁反而要整份重抓。
  // 抓不到就算了，換頁時照常下載。
  function file(url) {
    if (requested.has(url)) return;
    requested.add(url);
    fetch(url, { cache: 'force-cache', priority: 'low' }).then((response) => response.blob()).catch(() => {});
  }

  function filesOf(html, base) {
    const page = new DOMParser().parseFromString(html, 'text/html');
    const urls = [];
    const add = (value) => { if (value) urls.push(new URL(value, base).href); };
    page.querySelectorAll('link[rel="stylesheet"], link[rel="preload"]').forEach((link) => add(link.getAttribute('href')));
    page.querySelectorAll('img[src]').forEach((image) => add(image.getAttribute('src')));
    page.querySelectorAll('script').forEach((script) => {
      add(script.getAttribute('src') || script.dataset.src);
      for (const list of [script.dataset.imports, script.dataset.images]) list?.split(/\s+/).filter(Boolean).forEach(add);
    });
    return urls;
  }

  const idle = new Promise((resolve) => {
    const whenIdle = () => (global.requestIdleCallback ? global.requestIdleCallback(resolve, { timeout: 2000 }) : setTimeout(resolve, 300));
    if (document.readyState === 'complete') whenIdle();
    else global.addEventListener('load', whenIdle, { once: true });
  });

  async function page(href) {
    // 使用者開了省流量就不預抓。
    if (navigator.connection?.saveData) return;
    const url = new URL(href, global.location.href).href;
    if (pages.has(url)) return;
    pages.add(url);
    await idle;
    try {
      // 頁面本身要最新的：裡面的版號決定要抓哪些檔案。
      const response = await fetch(url, { cache: 'no-cache', priority: 'low' });
      if (response.ok) filesOf(await response.text(), url).forEach(file);
    } catch {
      // 斷線就不預抓，換頁時照常下載。
    }
  }

  global.WebGamePrefetch = { page };
})(window);
