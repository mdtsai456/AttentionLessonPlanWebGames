// 第 3 關後的中場提示：原本的「挑戰完成！第 3 關已結束」會讓學生以為整場玩完了（QA 10.05～10.11），
// 所以標題是「中場休息」，「挑戰完成！」只留給整場結束的結算畫面。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SITE_ROOT } from '../support/site.mjs';

const read = (file) => fs.readFileSync(`${SITE_ROOT}/${file}`, 'utf8');

test('五款遊戲共用的中場提示說明只完成一半，不寫「挑戰完成！」', () => {
  const source = read('shared/stage-clear.js');
  assert.match(source, /中場休息/);
  assert.match(source, /已完成一半的遊玩進度/);
  assert.doesNotMatch(source, /挑戰完成/);
});

// 結算標題有的寫在 HTML，有的由程式填。
for (const files of [
  ['DAT/player.js'], ['DCCS/js/ui/screens.js'], ['EFT/single.html'], ['EFT/double.html'],
  ['IM/single.html', 'IM/app.js'], ['TGame/single.html', 'TGame/single.js'], ['TGame/double.html', 'TGame/double.js'],
]) {
  test(`${files[0]}：結算標題是「挑戰完成！」`, () => {
    assert.match(files.map(read).join('\n'), /挑戰完成！/);
  });
}
