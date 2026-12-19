// js/debugParams.js：?sessionSeconds=、?seed= 只在本機開發時生效（#55）。
// 正式站帶這些參數會改變場次長度或題目順序，成績照樣送出，所以一律忽略。
// 單人與雙人資料夾各有一份，兩份都要驗、內容也要相同。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const GAME_DIRS = ['DCCS_single', 'DCCS_double'];
const repoUrl = new URL('../../', import.meta.url);

const LOCAL = ['localhost', '127.0.0.1', '[::1]', 'LOCALHOST'];
const REMOTE = ['webgames-production.up.railway.app', 'example.com', 'localhost.example.com', '192.168.1.10', ''];

// 被忽略時會 console.warn；測試裡收起來，不洗版。
async function quietly(fn) {
  const warn = console.warn;
  const warnings = [];
  console.warn = (message) => warnings.push(String(message));
  try {
    return { value: await fn(), warnings };
  } finally {
    console.warn = warn;
  }
}

test('兩份 debugParams.js 內容相同', async () => {
  const [single, double] = await Promise.all(
    GAME_DIRS.map((dir) => readFile(new URL(`${dir}/js/debugParams.js`, repoUrl), 'utf8'))
  );
  assert.equal(double, single);
});

for (const dir of GAME_DIRS) {
  const load = () => import(new URL(`${dir}/js/debugParams.js`, repoUrl).href);

  test(`${dir}：本機開發時 sessionSeconds、seed 照常生效`, async () => {
    const { readSessionSecondsOverride, readSeedOverride } = await load();
    for (const host of LOCAL) {
      assert.equal(readSessionSecondsOverride('?sessionSeconds=60', host), 60, host);
      assert.equal(readSeedOverride('?seed=42', host), 42, host);
    }
  });

  test(`${dir}：不是本機開發時忽略 sessionSeconds、seed`, async () => {
    const { readSessionSecondsOverride, readSeedOverride } = await load();
    for (const host of REMOTE) {
      const { value: seconds, warnings } = await quietly(() => readSessionSecondsOverride('?sessionSeconds=5', host));
      assert.equal(seconds, null, host);
      assert.match(warnings[0], /只在本機開發時生效/);
      const { value: seed } = await quietly(() => readSeedOverride('?seed=42', host));
      assert.equal(seed, undefined, host);
    }
  });

  test(`${dir}：沒帶參數時不提醒；本機的無效值照舊忽略`, async () => {
    const { readSessionSecondsOverride, readSeedOverride } = await load();
    const { value, warnings } = await quietly(() => [
      readSessionSecondsOverride('', 'example.com'),
      readSeedOverride('?other=1', 'example.com'),
    ]);
    assert.deepEqual(value, [null, undefined]);
    assert.deepEqual(warnings, []);
    const invalid = await quietly(() => [
      readSessionSecondsOverride('?sessionSeconds=2', 'localhost'),
      readSessionSecondsOverride('?sessionSeconds=abc', 'localhost'),
      readSeedOverride('?seed=abc', 'localhost'),
      readSeedOverride('?seed=', 'localhost'),
    ]);
    assert.deepEqual(invalid.value, [null, null, undefined, undefined]);
  });
}
