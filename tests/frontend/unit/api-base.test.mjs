import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../site.mjs';

function resolve(location) {
  const window = { location };
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/api-base.js`, 'utf8'), { window });
  return window.resolveApiBase();
}

test('/app/ 底下用同一個 origin 的 /api', () => {
  assert.equal(resolve({ pathname: '/app/Select/index.html', hostname: 'host.test', origin: 'https://host.test' }), 'https://host.test/api');
});

test('本機也打同一個 origin，不再轉到 5001（#198）', () => {
  assert.equal(resolve({ pathname: '/app/Select/index.html', hostname: '127.0.0.1', origin: 'http://127.0.0.1:5001' }), 'http://127.0.0.1:5001/api');
  assert.equal(resolve({ pathname: '/Select/index.html', hostname: 'localhost', origin: 'http://localhost:18931' }), 'http://localhost:18931/api');
});

test('後端位址只在 api-base.js 判斷，其他檔案不再各寫一份', () => {
  for (const file of ['shared/api.js', 'shared/require-student.js', 'shared/session-timeout.js', 'DCCS_single/js/net/apiBase.js', 'DCCS_double/js/net/apiBase.js']) {
    const text = fs.readFileSync(`${SITE_ROOT}/${file}`, 'utf8');
    assert.doesNotMatch(text, /zeabur\.app|:5001/, file);
  }
});

test('學生素材向自己的後端要，動物追擊令與漂浮泡泡不寫死素材服務網址（#116）', () => {
  for (const file of ['shared/dat-assets.js', 'shared/eft-assets.js', 'DAT_single/DAT_single.js', 'DAT_double/js/main.js', 'EFT_single/EFT_single.js', 'EFT_double/EFT_double.js']) {
    const text = fs.readFileSync(`${SITE_ROOT}/${file}`, 'utf8');
    assert.doesNotMatch(text, /https?:\/\//, file);
  }
});
