// 後端 API 位址，全站只在這裡判斷。各頁在 <head> 最先同步載入，
// api.js、require-student.js、login-share.js、game-lock.js 與 score-outbox.js 都用 window.resolveApiBase()。
// 頁面由後端掛在 /app/ 底下，API 一律在同一個 origin 的 /api（#198）。
(function (global) {
  global.resolveApiBase = function () {
    return global.location.origin + "/api";
  };
})(window);
