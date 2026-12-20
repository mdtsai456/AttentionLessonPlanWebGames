import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SITE_ROOT } from '../site.mjs';

const FONT = path.join(SITE_ROOT, 'shared/fonts/MaokenAssortedSans-TC.woff2');
const files = fs.readdirSync(SITE_ROOT, { recursive: true })
  .map((file) => file.split(path.sep).join('/'))
  .filter((file) => !/(^|\/)(node_modules|\.git|\.venv)(\/|$)/.test(file));

test('全站只留一份字型檔，放在 shared/fonts', () => {
  const fonts = files.filter((file) => /\.(ttf|otf|woff2?)$/i.test(file));
  assert.deepEqual(fonts, ['shared/fonts/MaokenAssortedSans-TC.woff2']);
  assert.ok(fs.statSync(FONT).size > 0);
});

test('@font-face 只在 shared/theme.css 宣告一次，指到 shared/fonts 的 woff2', () => {
  const sources = files.filter((file) => /\.(css|js)$/.test(file) && !file.startsWith('tests/'));
  const declared = sources.filter((file) => fs.readFileSync(path.join(SITE_ROOT, file), 'utf8').includes('@font-face'));
  assert.deepEqual(declared, ['shared/theme.css']);
  const text = fs.readFileSync(path.join(SITE_ROOT, 'shared/theme.css'), 'utf8');
  const urls = [...text.matchAll(/url\("([^"]*MaokenAssortedSans[^"]*)"\)/g)].map(([, url]) => url);
  assert.equal(urls.length, 1);
  assert.equal(path.resolve(SITE_ROOT, 'shared', urls[0]), FONT);
});
