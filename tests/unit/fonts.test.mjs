import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { SITE_ROOT } from '../support/site.mjs';

// 完整字型在 tools/fonts（不送到瀏覽器），tools/build_fonts.py 切成小檔放 shared/fonts。
const SOURCE = 'tools/fonts/MaokenAssortedSans-TC.woff2';
const files = fs.readdirSync(SITE_ROOT, { recursive: true })
  .map((file) => file.split(path.sep).join('/'))
  // test-results、playwright-report：Playwright 的 trace 會存頁面載入的字型與 CSS 副本。
  .filter((file) => !/(^|\/)(node_modules|\.git|\.venv|test-results|playwright-report)(\/|$)/.test(file));
const read = (file) => fs.readFileSync(path.join(SITE_ROOT, file), 'utf8');

const faces = [...read('shared/theme.css').matchAll(/@font-face \{([^}]*)\}/g)].map(([, body]) => ({
  file: `shared/${body.match(/url\("([^"]+)"\)/)[1]}`,
  ranges: body.match(/unicode-range: ([^;]+);/)[1].split(', ').map((range) => {
    const [from, to = from] = range.replace('U+', '').split('-');
    return [parseInt(from, 16), parseInt(to, 16)];
  }),
}));
const covers = (face, char) => face.ranges.some(([from, to]) => char.codePointAt(0) >= from && char.codePointAt(0) <= to);

test('字型只有 tools/fonts 的完整檔與 shared/fonts 的切片，切片全部由 theme.css 引用', () => {
  const fonts = files.filter((file) => /\.(ttf|otf|woff2?)$/i.test(file)).sort();
  assert.deepEqual(fonts, [...faces.map((face) => face.file), SOURCE].sort());
});

// 後端對帶雜湊的檔名回「永久可快取」（backend/main.py 的 SiteFiles）：內容換了檔名沒換，瀏覽器會一直用舊的。
test('字型切片的檔名都帶內容雜湊（SHA-256 的前 8 個字），而且和內容相符', () => {
  for (const { file } of faces) {
    const hash = createHash('sha256').update(fs.readFileSync(path.join(SITE_ROOT, file))).digest('hex').slice(0, 8);
    assert.ok(file.endsWith(`.${hash}.woff2`), `${file} 的內容雜湊是 ${hash}`);
  }
});

test('@font-face 只在 shared/theme.css 宣告', () => {
  const sources = files.filter((file) => /\.(css|js)$/.test(file) && !file.startsWith('tests/'));
  assert.deepEqual(sources.filter((file) => read(file).includes('@font-face')), ['shared/theme.css']);
});

test('常用字的切片排最後（範圍重疊時以它為準），而且夠小', () => {
  const core = faces.at(-1);
  assert.match(core.file, /\.core\.[0-9a-f]{8}\.woff2$/);
  const size = fs.statSync(path.join(SITE_ROOT, core.file)).size;
  assert.ok(size < 400 * 1024, `每一頁都要下載它，現在 ${Math.round(size / 1024)} KB`);
});

test('頁面文字、題庫與遊戲名稱的字都在常用字切片裡；缺字時重跑 tools/build_fonts.py', () => {
  const core = faces.at(-1);
  const rare = faces.slice(0, -1);
  const pages = files.filter((file) => /^(Home|Select|DCCS|DAT|EFT|TGame|IM)\/[^/]+\.html$/.test(file));
  assert.ok(pages.length > 10);
  const text = [...pages, 'TGame/asset/主題資料.csv', 'shared/games.js'].map(read).join('');
  // 只看中日韓文字；字型本來就沒有的字（例如表情符號）不算。
  const missing = [...new Set(text.match(/[\u3400-\u9fff]/g))]
    .filter((char) => !covers(core, char) && rare.some((face) => covers(face, char)));
  assert.deepEqual(missing, []);
});
