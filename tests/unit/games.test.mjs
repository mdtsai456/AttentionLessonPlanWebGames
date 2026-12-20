// 前端的遊戲清單 shared/games.js 要和後端的 backend/games.py 一致（#189）：
// 代號一樣，有沒有雙人版也一樣。順序不比：前端是畫面上的順序，後端是 seed.py 的順序。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

const window = {};
vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/games.js`, 'utf8'), { window });

/** 讀 backend/games.py 的 GAMES：每一行 Game("代號", ..., double_capable=True/False, ...)。 */
function backendGames() {
  const source = fs.readFileSync(`${SITE_ROOT}/backend/games.py`, 'utf8');
  const block = source.match(/^GAMES = \(\n([\s\S]*?)^\)/m);
  assert.ok(block, 'backend/games.py 找不到 GAMES = (...)');
  const games = [...block[1].matchAll(/^\s*Game\("([^"]+)".*double_capable=(True|False)/gm)]
    .map(([, id, double]) => ({ id, double: double === 'True' }));
  assert.ok(games.length > 0, 'backend/games.py 的 GAMES 沒有讀到任何遊戲');
  return games;
}

const byId = (games) => Object.fromEntries(games.map(({ id, double }) => [id, double]));

test('前端與後端的遊戲代號一樣', () => {
  // vm 裡建的陣列和這裡的 Array 不同原型，先轉成這裡的陣列再比。
  assert.deepEqual(Array.from(window.WebGameGames, (game) => game.id).sort(), backendGames().map((game) => game.id).sort());
});

test('前端的 double 和後端的 double_capable 一樣', () => {
  assert.deepEqual(byId(window.WebGameGames), byId(backendGames()));
});
