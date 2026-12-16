// _headers 要列出所有網頁與程式檔（Zeabur 只認完整路徑，/* 沒有作用）。
// 新增或改名檔案後忘了重新產生，部署後那個檔案又會被瀏覽器長時間快取成舊版。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SITE_ROOT } from '../site.mjs';

test('_headers 與 tools/build_headers.mjs 產生的內容一致（新增檔案後請執行 node tools/build_headers.mjs）', async () => {
  // Windows 的絕對路徑要轉成 file:// 網址才能 import。
  const { buildHeaders } = await import(pathToFileURL(path.join(SITE_ROOT, 'tools/build_headers.mjs')).href);
  const current = fs.readFileSync(path.join(SITE_ROOT, '_headers'), 'utf8');
  assert.equal(current, buildHeaders(SITE_ROOT));
});

test('_headers 涵蓋各遊戲的進入頁與共用的 game-runtime.js', () => {
  const current = fs.readFileSync(path.join(SITE_ROOT, '_headers'), 'utf8');
  for (const p of ['/', '/Home/index.html', '/Select/index.html', '/shared/game-runtime.js', '/TGame_double/app.js', '/DCCS_double/js/dccs.js']) {
    assert.ok(current.split('\n').includes(p), `缺少 ${p}`);
  }
  assert.ok(!current.split('\n').includes('/*'), 'Zeabur 不支援 /*，不要再加回去');
});
