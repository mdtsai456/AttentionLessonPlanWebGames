import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

/** 假的 document：只有 game-runtime.js 用到的部分。show(false) 是切到別的分頁，show(true) 是切回來。 */
function page(hidden = false) {
  let changed = null;
  return {
    get hidden() { return hidden; },
    addEventListener(name, listener) { if (name === 'visibilitychange') changed = listener; },
    show(visible) { hidden = !visible; changed(); },
  };
}

test('凍結排程、保存剩餘 delay，恢復時排除離頁時間並維持 UTC timestamp', () => {
  let now = 1000, serial = 0;
  const native = new Map();
  const window = {
    setTimeout: (fn, delay) => { native.set(++serial, { fn, due: now + delay }); return serial; },
    clearTimeout: (id) => native.delete(id),
    requestAnimationFrame: (fn) => { native.set(++serial, { fn: () => fn(now), due: now + 16 }); return serial; },
    cancelAnimationFrame: (id) => native.delete(id),
    performance: { now: () => now }, dispatchEvent: () => {}, document: page(),
  };
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/game-runtime.js`, 'utf8'), { window, Date: { now: () => now }, Event: class {} });
  const runtime = window.WebGameRuntime;
  let count = 0, frame = null;
  window.setTimeout(() => count++, 100);
  const canceled = window.setTimeout(() => { throw new Error('canceled callback ran'); }, 20);
  window.clearTimeout(canceled);
  window.requestAnimationFrame((time) => frame = time);
  now = 1010; runtime.pause();
  assert.equal(native.size, 0);
  now = 5000;
  assert.equal(runtime.now(), 1010);
  assert.equal(count, 0);
  runtime.resume();
  assert.equal(runtime.now(), 1010);
  assert.equal(runtime.toWallTime(1000), 1000);
  assert.equal(runtime.toWallTime(1020), 5010);
  assert.ok([...native.values()].some((task) => task.due === 5090));
  now = 5016;
  for (const [id, task] of [...native]) if (task.due <= now) { native.delete(id); task.fn(); }
  assert.equal(frame, 1026);
  assert.equal(count, 0);
  now = 5090;
  for (const [id, task] of [...native]) if (task.due <= now) { native.delete(id); task.fn(); }
  assert.equal(count, 1);
});

test('原生計時器（WebGameTimers）的編號交給 clearTimeout：清掉那個原生計時器，不誤刪同號的遊戲排程', () => {
  let serial = 0;
  const native = new Map();
  const window = {
    setTimeout: (fn) => { native.set(++serial, { fn }); return serial; },
    clearTimeout: (id) => native.delete(id),
    requestAnimationFrame: (fn) => { native.set(++serial, { fn }); return serial; },
    cancelAnimationFrame: (id) => native.delete(id),
    performance: { now: () => 0 }, dispatchEvent: () => {}, document: page(),
  };
  // require-student.js 在 game-runtime.js 換掉 setTimeout 之前記下的原生計時器。
  const nativeSetTimeout = window.setTimeout;
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/game-runtime.js`, 'utf8'), { window, Date: { now: () => 0 }, Event: class {} });
  let frames = 0;
  const frameId = window.requestAnimationFrame(() => frames++);
  const nativeId = nativeSetTimeout(() => { throw new Error('cleared timer ran'); }, 1000);
  assert.notEqual(frameId, nativeId);
  window.clearTimeout(nativeId);
  // 原生計時器被清掉，遊戲的那一幀還在。
  assert.equal([...native.keys()].includes(nativeId), false);
  for (const task of [...native.values()]) task.fn();
  assert.equal(frames, 1);
});

// #150：遊戲中途 Windows 把快了 10 分鐘的裝置時鐘往回調。關卡截止與時長要照實際經過的時間，
// 不能變成負數或灌大；startTime／endTime 用現在的裝置時間換算，結束一定不早於開始。
test('裝置時鐘中途往回調：遊戲時鐘照實際經過的時間走，暫停的剩餘時間不受影響，起訖時間用現在的裝置時間換算', () => {
  let wall = 1_000_000 + 600_000;
  let perf = 0;
  let serial = 0;
  const native = new Map();
  const window = {
    setTimeout: (fn, delay) => { native.set(++serial, { fn, due: perf + delay }); return serial; },
    clearTimeout: (id) => native.delete(id),
    requestAnimationFrame: (fn) => { native.set(++serial, { fn: () => fn(perf), due: perf + 16 }); return serial; },
    cancelAnimationFrame: (id) => native.delete(id),
    performance: { now: () => perf }, dispatchEvent: () => {}, document: page(),
  };
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/game-runtime.js`, 'utf8'), { window, Date: { now: () => wall }, Event: class {} });
  const runtime = window.WebGameRuntime;
  const start = runtime.now();
  window.setTimeout(() => {}, 60_000);

  perf += 30_000; wall += 30_000;
  wall -= 600_000; // 校正時鐘：往回 10 分鐘
  perf += 1_000; wall += 1_000;
  assert.equal(runtime.now() - start, 31_000);

  runtime.pause();
  assert.equal(native.size, 0);
  perf += 9_000; wall += 9_000;
  runtime.resume();
  // 暫停前已過 31 秒，剩 29 秒。
  assert.deepEqual([...native.values()].map((task) => task.due), [perf + 29_000]);

  perf += 29_000; wall += 29_000;
  const end = runtime.now();
  assert.equal(end - start, 60_000);
  const startWall = runtime.toWallTime(start);
  const endWall = runtime.toWallTime(end);
  assert.equal(endWall, wall);
  // 起訖相差實際經過的時間（含暫停的 9 秒），不會是負的。
  assert.equal(endWall - startWall, 69_000);
});

test('遊戲時鐘的數值對齊載入時的裝置時間（毫秒時間戳），沒有 toWallTime 的舊用法也看得懂', () => {
  const window = {
    setTimeout: () => 1, clearTimeout: () => {}, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    performance: { now: () => 1234.5 }, dispatchEvent: () => {}, document: page(),
  };
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/game-runtime.js`, 'utf8'), { window, Date: { now: () => 1_765_000_000_000 }, Event: class {} });
  assert.equal(window.WebGameRuntime.now(), 1_765_000_000_000);
  assert.equal(window.WebGameRuntime.toWallTime(window.WebGameRuntime.now()), 1_765_000_000_000);
});

test('裝置時鐘沒被調整時，toWallTime 的差剛好等於遊戲時鐘的差：Date.now 整數毫秒的零頭不算', () => {
  let perf = 0.3;
  let wall = 1_765_000_000_000;
  const window = {
    setTimeout: () => 1, clearTimeout: () => {}, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    performance: { now: () => perf }, dispatchEvent: () => {}, document: page(),
  };
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/game-runtime.js`, 'utf8'), { window, Date: { now: () => wall }, Event: class {} });
  const runtime = window.WebGameRuntime;
  const start = runtime.now();
  perf = 2447.5;
  wall = 1_765_000_002_447;
  const end = runtime.now();
  const startWall = runtime.toWallTime(start);
  wall += 1;
  const endWall = runtime.toWallTime(end);
  assert.equal(endWall - startWall, end - start);
});

test('performance.now 有小數時，now() 與 toWallTime() 仍是整數毫秒（後端的 startTime／endTime 要整數），暫停前後 now() 不倒退', () => {
  let perf = 10.7;
  let wall = 1_765_000_000_000;
  const window = {
    setTimeout: () => 1, clearTimeout: () => {}, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    performance: { now: () => perf }, dispatchEvent: () => {}, document: page(),
  };
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/game-runtime.js`, 'utf8'), { window, Date: { now: () => wall }, Event: class {} });
  const runtime = window.WebGameRuntime;
  const values = [];
  const sample = () => {
    const value = runtime.now();
    values.push(value);
    assert.ok(Number.isInteger(value), `now() ${value}`);
    assert.ok(Number.isInteger(runtime.toWallTime(value)), `toWallTime(${value})`);
  };
  sample();
  perf = 1234.9; wall += 1224; sample();
  runtime.pause();
  perf = 2000.2; wall += 765; sample();
  runtime.resume(); sample();
  perf = 2000.9; sample();
  for (let i = 1; i < values.length; i += 1) assert.ok(values[i] >= values[i - 1], values.join(','));
});

test('切到別的分頁就暫停，切回來接著走；離開確認開著時切走再回來仍然暫停；在背景開的頁面等切過來才開始', () => {
  let now = 1000;
  const open = (document) => {
    const window = {
      setTimeout: () => 0, clearTimeout: () => {}, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
      performance: { now: () => now }, dispatchEvent: () => {}, document,
    };
    vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/game-runtime.js`, 'utf8'), { window, Date: { now: () => now }, Event: class {} });
    return window.WebGameRuntime;
  };
  const tab = page();
  const runtime = open(tab);
  tab.show(false);
  now = 21_000;
  assert.equal(runtime.now(), 1000);
  tab.show(true);
  assert.equal(runtime.paused, false);
  assert.equal(runtime.now(), 1000);

  runtime.pause('leave-confirm');
  tab.show(false);
  tab.show(true);
  assert.equal(runtime.paused, true);

  const background = page(true);
  const opened = open(background);
  opened.resume(); // 登入驗證完成
  assert.equal(opened.paused, true);
  background.show(true);
  assert.equal(opened.paused, false);
});

test('span：startTime、endTime 換成裝置時間，duration 不含暫停；mean 沒有資料時是 null', () => {
  let perf = 0;
  const base = 1_765_000_000_000;
  const window = {
    setTimeout: () => 1, clearTimeout: () => {}, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    performance: { now: () => perf }, dispatchEvent: () => {}, document: page(),
  };
  vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/shared/game-runtime.js`, 'utf8'), { window, Date: { now: () => base + perf }, Event: class {} });
  const runtime = window.WebGameRuntime;
  const start = runtime.now();
  perf = 1000;
  runtime.pause();
  perf = 6000;
  runtime.resume();
  perf = 8000;
  assert.deepEqual({ ...runtime.span(start, runtime.now()) }, { startTime: base, endTime: base + 8000, duration: 3000 });
  assert.equal(runtime.mean([]), null);
  assert.equal(runtime.mean([100, 0, 200]), 100);
});
