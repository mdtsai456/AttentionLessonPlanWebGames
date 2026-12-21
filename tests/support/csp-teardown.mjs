// playwright.config.mjs 的 globalTeardown：整輪測試結束後，假後端收到任何一筆 CSP 違規回報，這輪就失敗（#236）。
// 違規回報由瀏覽器自己送（假後端的標頭帶 report-uri），所以不論測試怎麼開頁面（自己的 browser context、
// bfcache 用的另一個瀏覽器、雙人的兩個分頁），都不必在測試裡另外掛監聽。
// 收到的當下假後端已經印出來；這裡再列一次，失敗原因集中在最後。
import { describeViolation } from './csp.mjs';

export default async function checkCspReports() {
  const port = Number(process.env.E2E_PORT || 18931);
  const response = await fetch(`http://127.0.0.1:${port}/__test/csp-reports`);
  if (!response.ok) throw new Error(`讀不到假後端的 CSP 違規回報（HTTP ${response.status}）`);
  const reports = await response.json();
  if (reports.length === 0) return;
  const lines = [...new Set(reports.map(describeViolation))];
  throw new Error(`頁面違反 Content-Security-Policy（backend/csp.json）${reports.length} 次：\n${lines.join('\n')}`);
}
