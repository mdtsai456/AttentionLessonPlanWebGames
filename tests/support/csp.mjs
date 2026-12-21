// 瀏覽器測試跑在和正式站一樣的 Content-Security-Policy 下（#236）。
// 規則只寫在 backend/csp.json，這裡和 backend/csp.py 讀同一份、用同樣的方式組成標頭；改規則只改那份檔案。
// 假後端（server.mjs）在每個回應帶這個標頭，另加 report-uri：違規回報都收在假後端，
// 整輪測試結束時 csp-teardown.mjs 有任何一筆就讓這輪失敗。
import fs from 'node:fs';
import path from 'node:path';

// 規則跟著測試這份 repo，不跟著 SITE_ROOT：測舊版網站時照樣用現在的規則。
const POLICY_FILE = path.join(import.meta.dirname, '..', '..', 'backend', 'csp.json');
// csp.json 裡代表「素材平台的來源」的字（同 backend/csp.py 的 ASSET_PLACEHOLDER）。
const ASSET_PLACEHOLDER = 'ASSET_API_BASE';

// 測試裡的素材平台：等於假後端的 ASSET_API_BASE。學生素材的網址都要在這個來源底下，正式後端也只回這個主機的網址。
export const ASSET_ORIGIN = 'https://assets.test';

// 假後端收違規回報的路徑。
export const CSP_REPORT_PATH = '/__test/csp-report';

/** 組成 Content-Security-Policy 標頭，同 backend/csp.py 的 build（assetOrigin 已經是來源）。 */
export function contentSecurityPolicy(assetOrigin = ASSET_ORIGIN) {
  const directives = JSON.parse(fs.readFileSync(POLICY_FILE, 'utf8'));
  return Object.entries(directives)
    .map(([name, sources]) => [name, ...sources.map((source) => (source === ASSET_PLACEHOLDER ? assetOrigin : source)).filter(Boolean)].join(' '))
    .join('; ');
}

/** 一筆違規回報（瀏覽器送的 csp-report）寫成一行：哪一頁、違反哪一條、擋了什麼、哪支程式第幾行。 */
export function describeViolation(report) {
  const where = report['source-file'] ? ` (${report['source-file']}:${report['line-number'] ?? '?'})` : '';
  return `${report['document-uri']}：${report['effective-directive'] || report['violated-directive']} 擋下 ${report['blocked-uri'] || '（行內）'}${where}`;
}
