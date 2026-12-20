import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SITE_ROOT } from '../support/site.mjs';

// shared/theme.css 的顏色變數：用到的頁面沒載入 theme.css，顏色就整個不見（var() 沒有值）。
const THEME = path.join(SITE_ROOT, 'shared/theme.css');
const themeVars = [...fs.readFileSync(THEME, 'utf8').matchAll(/(--[\w-]+)\s*:/g)].map(([, name]) => name);

const files = fs.readdirSync(SITE_ROOT, { recursive: true })
  .map((file) => file.split(path.sep).join('/'))
  .filter((file) => !/(^|\/)(node_modules|\.git|\.venv|tests|test-results|playwright-report)(\/|$)/.test(file));
const pages = files.filter((file) => file.endsWith('.html'));

// 這兩支腳本執行時才把自己的樣式表插進頁面。
const INJECTED = { 'shared/fireworks.js': 'shared/fireworks.css', 'shared/stage-clear.js': 'shared/stage-clear.css' };

function relative(page, ref) {
  return path.relative(SITE_ROOT, path.resolve(SITE_ROOT, path.dirname(page), ref.split(/[?#]/)[0])).split(path.sep).join('/');
}

function stylesheetsOf(page) {
  const html = fs.readFileSync(path.join(SITE_ROOT, page), 'utf8');
  const sheets = [...html.matchAll(/<link\b[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => /rel="stylesheet"/.test(tag))
    .map((tag) => tag.match(/href="([^"]+)"/)?.[1])
    .filter((href) => href && !/^https?:/.test(href))
    .map((href) => relative(page, href));
  const scripts = [...html.matchAll(/<script\b[^>]*\b(?:data-)?src="([^"]+)"/g)].map(([, src]) => relative(page, src));
  for (const script of scripts) if (INJECTED[script]) sheets.push(INJECTED[script]);
  return sheets;
}

test('theme.css 有顏色變數', () => {
  assert.ok(themeVars.length > 0);
});

test('樣式用到 theme.css 變數的頁面，都在自己的樣式表前面載入 shared/theme.css', () => {
  let checked = 0;
  for (const page of pages) {
    const sheets = stylesheetsOf(page);
    const users = sheets.filter((sheet) => sheet !== 'shared/theme.css' && fs.existsSync(path.join(SITE_ROOT, sheet))
      && themeVars.some((name) => fs.readFileSync(path.join(SITE_ROOT, sheet), 'utf8').includes(`var(${name})`)));
    if (users.length === 0) continue;
    checked += 1;
    const at = sheets.indexOf('shared/theme.css');
    assert.ok(at >= 0, `${page} 用了 ${users.join('、')} 卻沒載入 shared/theme.css`);
    for (const sheet of users) assert.ok(at < sheets.indexOf(sheet), `${page}：theme.css 要排在 ${sheet} 前面`);
  }
  // 只防這項測試什麼都沒檢查就通過；頁數會隨合併資料夾、說明頁變少，所以不寫死。
  assert.ok(checked >= 10, `只檢查到 ${checked} 頁`);
});

test('沒有頁面另外定義 theme.css 的變數', () => {
  for (const file of files.filter((name) => name.endsWith('.css') && name !== 'shared/theme.css')) {
    const text = fs.readFileSync(path.join(SITE_ROOT, file), 'utf8');
    for (const name of themeVars) assert.ok(!new RegExp(`${name}\\s*:`).test(text), `${file} 又定義了 ${name}`);
  }
});
