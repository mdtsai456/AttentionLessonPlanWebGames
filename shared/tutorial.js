// 說明頁：學生在讀規則的時候，先把這款遊戲與它的字型抓好，按下開始就不必再等。
(function () {
  const start = [...document.querySelectorAll('a.btn-green')].find((link) => link.getClientRects().length > 0);
  if (start) window.WebGamePrefetch?.page(start.href);
  // 這一頁用不到遊戲裡的字型（標題有自己的小檔，內文是系統字），要另外叫瀏覽器抓。
  // 用英文字母指定：它只在 core 那一段；拿中文字問，範圍重疊的罕用字切片也會一起下載。
  document.fonts.load('800 16px MaokenAssortedSans', 'A').catch(() => {});
})();
