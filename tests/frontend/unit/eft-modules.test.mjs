// 漂浮泡泡的頁面模組與 shared 模組：靜態檔沒有 Cache-Control，瀏覽器可能把不同時間的快取混用。
// 例如新的 EFT_single.js 配舊的 eft-player.js，存成績時呼叫不存在的 assetsSnapshot 而丟例外，成績沒送出（#154）。
// 所以頁面模組與改過的 shared 模組網址都帶版號；同一個 shared 模組各處用同一個版號，頁面裡才只有一份
//（eft-assets.js 記著每位玩家的素材查詢，兩份會各查一次）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SITE_ROOT } from '../site.mjs';

const read = (file) => fs.readFileSync(`${SITE_ROOT}/${file}`, 'utf8');
const importsOf = (file) => [...read(file).matchAll(/from '([^']+)'|^import '([^']+)'/gm)].map((match) => match[1] || match[2]);

test('漂浮泡泡兩個頁面載入的頁面模組帶版號', () => {
  for (const [html, module] of [['EFT_single/EFT_single.html', 'EFT_single.js'], ['EFT_double/EFT_double.html', 'EFT_double.js']]) {
    const src = read(html).match(new RegExp(`data-src="(${module.replace('.', '\\.')}[^"]*)" data-type="module"`))?.[1];
    assert.match(src || '', /\?v=\d+$/, html);
  }
});

test('eft-player.js 與 eft-assets.js 各處都用同一個版號載入', () => {
  const specifiers = ['EFT_single/EFT_single.js', 'EFT_double/EFT_double.js', 'shared/eft-player.js'].flatMap(importsOf);
  for (const module of ['eft-player.js', 'eft-assets.js']) {
    const found = specifiers.filter((specifier) => specifier.split('?')[0].endsWith(`/${module}`));
    assert.ok(found.length > 0, module);
    found.forEach((specifier) => assert.match(specifier, /\?v=\d+$/, specifier));
    assert.equal(new Set(found.map((specifier) => specifier.split('?')[1])).size, 1, `${module}: ${found.join(', ')}`);
  }
});
