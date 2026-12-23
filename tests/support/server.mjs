// 所有瀏覽器測試共用的假後端：提供專案根目錄的靜態檔，以及登入、成績票、成績、素材、報表等假的 /api。
// playwright.config.mjs 用 `node tests/support/server.mjs` 啟動一份（連接埠 E2E_PORT）；
// 要第二份假後端的測試（例如故意製造 CSP 違規、不能算進整輪檢查的 site/csp.spec.mjs）用 startFakeBackend() 另開一份。
// 測試要改某個請求的回應（失敗、卡住、特定報表）時用 page.route 蓋過，其餘照這裡回應。
// 不攔截請求：bfcache 的測試需要真的 HTTP 回應（攔截請求會讓 Chrome 停用 bfcache）。
// 每個回應都帶正式站的 Content-Security-Policy（csp.mjs），違規回報收在這裡，見 csp-teardown.mjs。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SITE_ROOT } from './site.mjs';
import { fakeTicket, ticketMatches } from './ticket.mjs';
import { contentSecurityPolicy, describeViolation, CSP_REPORT_PATH } from './csp.mjs';

// token 的第一段（`.` 之前）決定是哪個身分；測試在後面接上亂數，同一個身分的不同登入才分得開（登出只撤銷那一個）。
export const FIXTURES = {
  'student-token': { role: 'student', grade: 'G9', caseId: 'S99', school: 'TEST', studentKey: 'G9_S99' },
  'student2-token': { role: 'student', grade: 'G8', caseId: 'S88', school: 'TEST', studentKey: 'G8_S88' },
  'alternate-token': { role: 'student', grade: 'G8', caseId: 'S77', school: 'T2', studentKey: 'G8_S77' },
  'teacher-token': { role: 'teacher', teacherId: 1, teacherName: '測試', school: 'TEST' },
};

// 登入剩餘時間：只回 expiresIn（剩餘秒數），不回 expiresAt（#184）。頁面只看 expiresIn，不受假時鐘的日期影響；
// 後端雖然兩個都回，這裡不給 expiresAt，頁面又改回去讀它時測試才抓得到。
const SESSION_SECONDS = 3600;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.csv': 'text/csv; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  try { return JSON.parse(text || 'null'); } catch { return null; }
}

function expiry(seconds = SESSION_SECONDS) {
  return { expiresIn: seconds };
}

/**
 * 開一份假後端。port 0 表示隨機連接埠。
 * cspReports() 是到目前為止收到的 CSP 違規回報（瀏覽器送的 csp-report 內容）；logCsp 為 false 時收到不印出來
 * （故意製造違規的測試用）。
 * @returns {Promise<{ origin: string, close: () => Promise<void>, cspReports: () => object[] }>}
 */
export async function startFakeBackend({ port = 0, root = SITE_ROOT, logCsp = true } = {}) {
  // 正式站的規則，加上把違規回報送回這裡的 report-uri（只有測試加）。
  const policy = `${contentSecurityPolicy()}; report-uri ${CSP_REPORT_PATH}`;
  const cspReports = [];
  const revoked = new Set();
  // 測試用 /__test/hold 擋住的 token → 等 /__test/release 才回應的 /api/auth/me。
  const held = new Map();

  /** 這個 token 是哪位學生（拿成績票、回報被退回的成績時用）。slow 也是 student-token。 */
  function studentOf(token) {
    if (revoked.has(token)) return null;
    if (token.startsWith('slow')) return FIXTURES['student-token'];
    const body = FIXTURES[token.split('.')[0]];
    return body && body.role === 'student' ? body : null;
  }

  async function handleApi(req, res, url, token) {
    if (url.pathname === '/api/auth/me') {
      if (held.has(token)) await new Promise((release) => held.get(token).push(release));
      if (token.startsWith('expired')) return json(res, 200, { ...FIXTURES['student-token'], ...expiry(0) });
      if (token.startsWith('offline')) return json(res, 503, {});
      if (token.startsWith('slow')) {
        const timer = setTimeout(() => json(res, 200, { ...FIXTURES['student-token'], ...expiry() }), 6500);
        res.on('close', () => clearTimeout(timer));
        return;
      }
      const body = FIXTURES[token.split('.')[0]];
      if (!body || revoked.has(token)) return json(res, 401, { detail: '請重新登入' });
      return json(res, 200, { ...body, ...expiry() });
    }
    if (url.pathname === '/api/auth/logout') {
      revoked.add(token);
      res.writeHead(204);
      return res.end();
    }
    if (url.pathname === '/api/sessions/ticket') {
      if (token.startsWith('offline')) return json(res, 503, {});
      const owner = studentOf(token);
      if (!owner) return json(res, 401, { detail: '請重新登入' });
      const { gameId, submissionId } = (await readJson(req)) || {};
      return json(res, 200, { ticket: fakeTicket(owner, gameId, submissionId) });
    }
    if (url.pathname === '/api/sessions') {
      // 同正式後端：沒有本人這一局的成績票就不收（#147）。
      if (!ticketMatches(await readJson(req))) return json(res, 400, { detail: '成績票無效' });
      return json(res, 201, { sessionId: 'http-test-session', message: '已接收' });
    }
    // 被退回的成績回報（#139）：只要是學生登入就收。
    if (url.pathname === '/api/sessions/rejections') {
      if (!studentOf(token)) return json(res, 401, { detail: '請重新登入' });
      return json(res, 201, { recorded: true });
    }
    if (url.pathname === '/api/me/rejected-scores') return json(res, 200, { school: 'TEST', total: 0, rejected: [] });
    if (url.pathname === '/api/attention/me') return json(res, 200, { result: 0 });
    // 同後端沒設 ASSET_API_BASE：沒有學生素材，遊戲立刻用內建圖片。
    if (url.pathname === '/api/assets/me') return json(res, 200, { DAT: { assets: { files: [] } }, EFT: { assets: { files: [] } } });
    // 報表預設沒有紀錄：遊戲照舊從第 1 關開始。要模擬已完成前半時，測試用 page.route 蓋過。
    if (/^\/api\/students\/[^/]+\/report$/.test(url.pathname)) return json(res, 200, { records: [] });
    return json(res, 200, { students: [], sessions: [] });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    res.setHeader('Content-Security-Policy', policy);
    // 瀏覽器的 CSP 違規回報：記下來，當場印到 stderr（Playwright 的輸出看得到）。
    // 摘要之後再印整份回報（violated-directive、disposition、script-sample、source-file、status-code 等）：
    // 沒有 source-file 的違規（例如 #252）只看摘要查不出來源。
    if (url.pathname === CSP_REPORT_PATH && req.method === 'POST') {
      const report = (await readJson(req))?.['csp-report'] || {};
      cspReports.push(report);
      if (logCsp) console.error(`CSP 違規：${describeViolation(report)}\n  完整回報：${JSON.stringify(report)}`);
      res.writeHead(204);
      return res.end();
    }
    if (url.pathname === '/__test/csp-reports') return json(res, 200, cspReports);
    if (url.pathname === '/__test/revoke') {
      revoked.add(url.searchParams.get('token'));
      return json(res, 200, {});
    }
    // 之後這個 token 的 /api/auth/me 先不回，等 /__test/release 才照常回應：登入驗證何時完成由測試決定。
    // bfcache 的測試不能用 page.route 擋（攔截請求會讓 Chrome 停用 bfcache），用這兩個。
    if (url.pathname === '/__test/hold') {
      held.set(url.searchParams.get('token'), []);
      return json(res, 200, {});
    }
    if (url.pathname === '/__test/release') {
      const target = url.searchParams.get('token');
      const waiting = held.get(target) || [];
      held.delete(target);
      waiting.forEach((release) => release());
      return json(res, 200, {});
    }
    if (url.pathname.startsWith('/api/')) return handleApi(req, res, url, token);
    // 沒有 favicon：回 204，不讓 404 出現在頁面的 console 錯誤裡。
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403);
      return res.end();
    }
    try {
      const target = fs.statSync(file).isDirectory() ? path.join(file, 'index.html') : file;
      const body = await fs.promises.readFile(target);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(target)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    cspReports: () => [...cspReports],
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

// playwright.config.mjs 的 webServer：連接埠已被佔用時直接失敗，避免測到別的伺服器。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { origin } = await startFakeBackend({ port: Number(process.env.E2E_PORT || 18931) });
  console.log(`假後端：${origin}`);
}
