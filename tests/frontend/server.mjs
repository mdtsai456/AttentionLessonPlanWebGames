// 獨立 HTTP 驗證服務，bfcache 測試不攔截瀏覽器請求。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { SITE_ROOT } from './site.mjs';
import { fakeTicket, ticketMatches } from './fake-ticket.mjs';
const port = Number(process.env.E2E_PORT || 18931);
const revoked = new Set();
const fixtures = {
  'student-token': { role: 'student', grade: 'G9', caseId: 'S99', school: 'TEST', studentKey: 'G9_S99' },
  'student2-token': { role: 'student', grade: 'G8', caseId: 'S88', school: 'TEST', studentKey: 'G8_S88' },
  'alternate-token': { role: 'student', grade: 'G8', caseId: 'S77', school: 'T2', studentKey: 'G8_S77' },
  'teacher-token': { role: 'teacher', teacherId: 1, teacherName: '測試', school: 'TEST' },
};
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };
/** 拿成績票時這個 token 是哪位學生：同 /api/auth/me 的對應（slow、delayed 也是 student-token）。 */
function ticketOwner(token) {
  if (revoked.has(token)) return null;
  if (token.startsWith('slow') || token.startsWith('delayed')) return fixtures['student-token'];
  const body = fixtures[token.split('.')[0]];
  return body && body.role === 'student' ? body : null;
}
async function readJson(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  try { return JSON.parse(text || 'null'); } catch { return null; }
}
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (url.pathname === '/__test/revoke') {
    revoked.add(url.searchParams.get('token')); return json(res, 200, {});
  }
  if (url.pathname === '/api/auth/me') {
    if (token.startsWith('expired')) return json(res, 200, { ...fixtures['student-token'], expiresAt: new Date(Date.now() - 1000).toISOString() });
    if (token.startsWith('offline')) return json(res, 503, {});
    if (token.startsWith('slow')) {
      const timer = setTimeout(() => json(res, 200, fixtures['student-token']), 6500);
      res.on('close', () => clearTimeout(timer)); return;
    }
    if (token.startsWith('delayed')) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      return json(res, 200, { ...fixtures['student-token'], expiresAt: new Date(Date.now() + 3600000).toISOString() });
    }
    const body = fixtures[token.split('.')[0]];
    if (!body || revoked.has(token)) return json(res, 401, { detail: '請重新登入' });
    return json(res, 200, { ...body, expiresAt: new Date(Date.now() + 3600000).toISOString() });
  }
  if (url.pathname === '/api/auth/logout') { revoked.add(token); res.writeHead(204); return res.end(); }
  if (url.pathname === '/api/sessions/ticket') {
    if (token.startsWith('offline')) return json(res, 503, {});
    const owner = ticketOwner(token);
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
    if (!ticketOwner(token)) return json(res, 401, { detail: '請重新登入' });
    return json(res, 201, { recorded: true });
  }
  if (url.pathname === '/api/me/rejected-scores') return json(res, 200, { school: 'TEST', total: 0, rejected: [] });
  if (url.pathname === '/api/attention/me') return json(res, 200, { result: 0 });
  // 同後端沒設 ASSET_API_BASE：沒有學生素材，遊戲立刻用內建圖片。
  if (url.pathname === '/api/assets/me') return json(res, 200, { DAT: { assets: { files: [] } }, EFT: { assets: { files: [] } } });
  if (url.pathname.startsWith('/api/')) return json(res, 200, { students: [], sessions: [] });
  const file = path.resolve(SITE_ROOT, '.' + decodeURIComponent(url.pathname));
  if (!file.startsWith(SITE_ROOT + path.sep)) { res.writeHead(403); return res.end(); }
  try {
    const target = fs.statSync(file).isDirectory() ? path.join(file, 'index.html') : file;
    res.writeHead(200, { 'Content-Type': types[path.extname(target)] || 'application/octet-stream' });
    fs.createReadStream(target).pipe(res);
  } catch { res.writeHead(404); res.end(); }
}).listen(port, '127.0.0.1');
