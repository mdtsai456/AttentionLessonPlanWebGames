// 場域總覽的計算：每個數字都附手算過程。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(SITE_ROOT, 'shared', 'games.js'), 'utf8'), { window });
vm.runInNewContext(
  fs.readFileSync(path.join(SITE_ROOT, 'Teacher_platform', 'overview-stats.js'), 'utf8'),
  { window },
);
const Stats = window.WebGameOverviewStats;
const GAMES = ['DCCS', 'DAT', 'EFT', 'TGame', 'IM'];

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} 應為 ${expected}`);

/** 完整玩完 6 關的一列。 */
const whole = (gameType, day, accuracy, extra = {}) => ({
  gameType, mode: 'single', currentDay: day, startTime: `2026-09-28 04:0${GAMES.indexOf(gameType)}:00`,
  stats: { stage: 6, accuracy, levelAccuracy: [1, 1, 1, 1, 1, 1], avgReactionMs: 1000, ...extra.stats },
  ...extra.record,
});

/** 某一次五款都玩完，正確率相同。 */
const fullDay = (day, accuracy) => GAMES.map((game) => whole(game, day, accuracy));

test('每 3 次是一個訓練週，前 12 次是第一個月', () => {
  assert.deepEqual([1, 3, 4, 12, 13, 24].map(Stats.weekOf), [1, 1, 2, 4, 5, 8]);
  assert.deepEqual([1, 12, 13, 24].map(Stats.cycleOf), [1, 1, 2, 2]);
});

test('五款都玩完才算做完一次；只做一部分的另外計', () => {
  const records = [
    ...fullDay(1, 0.8),
    // 第 2 次少玩一款
    ...fullDay(2, 0.8).slice(0, 4),
    // 第 3 次五款都有，但賽道攔截只玩了前 3 關
    ...fullDay(3, 0.8).slice(1),
    { gameType: 'DCCS', mode: 'single', currentDay: 3, startTime: '2026-10-02T04:00:00Z', stats: { stage: 3, accuracy: 0.5 } },
  ];
  const summary = Stats.summarizeStudent(records);
  assert.equal(summary.completedDays, 1);
  assert.equal(summary.partialDays, 2);
  assert.equal(summary.lastDay, 3);
  assert.equal(summary.days[3].games.DCCS.complete, false);
});

test('雙人場也算玩完，但不進平均', () => {
  const records = fullDay(1, 0.6).map((record) =>
    record.gameType === 'EFT' ? { ...record, mode: 'double', stats: { ...record.stats, accuracy: 1 } } : record);
  const summary = Stats.summarizeStudent(records);
  assert.equal(summary.completedDays, 1);
  assert.equal(summary.days[1].games.EFT.single, null);
  // 四款單人都是 0.6；漂浮泡泡只有雙人場，不算。
  near(Stats.studentWeekly(summary)[0], 0.6);
});

test('分兩段玩：正確率是合計答對 ÷ 合計題數，反應時間依題數加權', () => {
  const records = [
    { gameType: 'DCCS', mode: 'single', currentDay: 1, startTime: '2026-09-28T04:00:00Z',
      stats: { stage: 3, accuracy: 0.9, correctCount: 27, wrongCount: 3, questionCount: 30, levelAccuracy: '0.9,0.9,0.9', avgReactionMs: 1000 } },
    { gameType: 'DCCS', mode: 'single', currentDay: 1, startTime: '2026-09-28T04:20:00Z',
      stats: { stage: 6, accuracy: 0.5, correctCount: 5, wrongCount: 5, questionCount: 10, levelAccuracy: '0.5,0.5,0.5', avgReactionMs: 2000 } },
  ];
  const single = Stats.summarizeStudent(records).days[1].games.DCCS.single;
  near(single.accuracy, 32 / 40);                       // (27 + 5) ÷ (30 + 10) = 0.8，不是 (0.9 + 0.5) ÷ 2
  near(single.reactionMs, (1000 * 30 + 2000 * 10) / 40); // 1250
  assert.equal(Stats.summarizeStudent(records).days[1].games.DCCS.complete, true);
});

test('指令出擊沒有總題數，分段合併時用答對加答錯', () => {
  const records = [
    { gameType: 'IM', mode: 'single', currentDay: 1, startTime: '2026-09-28T04:00:00Z',
      stats: { stage: 3, accuracy: 1, correctCount: 3, wrongCount: 0, levelAccuracy: '1,1,1' } },
    { gameType: 'IM', mode: 'single', currentDay: 1, startTime: '2026-09-28T04:20:00Z',
      stats: { stage: 6, accuracy: 1 / 3, correctCount: 1, wrongCount: 2, levelAccuracy: '1,0,0' } },
  ];
  near(Stats.summarizeStudent(records).days[1].games.IM.single.accuracy, 4 / 6);
});

test('只玩了前半就用前半的成績，而且不算玩完', () => {
  const records = [{ gameType: 'EFT', mode: 'single', currentDay: 1, startTime: '2026-09-28T04:00:00Z',
    stats: { stage: 3, accuracy: 0.7, levelAccuracy: '0.7,0.7,0.7' } }];
  const game = Stats.summarizeStudent(records).days[1].games.EFT;
  near(game.single.accuracy, 0.7);
  assert.equal(game.complete, false);
});

test('同一次有完整的一列時，不拿前後半來合併', () => {
  const records = [
    { gameType: 'EFT', mode: 'single', currentDay: 1, startTime: '2026-09-28T04:00:00Z', stats: { stage: 3, accuracy: 0.2, correctCount: 2, questionCount: 10 } },
    whole('EFT', 1, 0.9),
  ];
  near(Stats.summarizeStudent(records).days[1].games.EFT.single.accuracy, 0.9);
});

test('學生的一週：各款先各自平均，再等權平均', () => {
  // 第 1 週（第 1～3 次）：賽道攔截玩了三次 0.4、0.5、0.6，平均 0.5；漂浮泡泡只玩一次 0.9。
  // 等權平均是 (0.5 + 0.9) ÷ 2 = 0.7。把四場直接平均會是 0.6，被玩得多的那款拉走。
  const records = [whole('DCCS', 1, 0.4), whole('DCCS', 2, 0.5), whole('DCCS', 3, 0.6), whole('EFT', 1, 0.9)];
  const weekly = Stats.studentWeekly(Stats.summarizeStudent(records));
  near(weekly[0], 0.7);
  assert.deepEqual(Array.from(weekly.slice(1)), [null, null, null, null, null, null, null]);
  near(Stats.studentWeekly(Stats.summarizeStudent(records), { game: 'DCCS' })[0], 0.5);
});

test('場域的一週：每位學生份量相同，沒來的不算進去', () => {
  // 甲這週一場 100%；乙這週三場都是 50%；丙沒來。
  // 場域平均 (1.0 + 0.5) ÷ 2 = 0.75，有資料的是 2 位。把四場直接平均會是 0.625。
  const jia = Stats.summarizeStudent([whole('DCCS', 1, 1)]);
  const yi = Stats.summarizeStudent([whole('DCCS', 1, 0.5), whole('DCCS', 2, 0.5), whole('DCCS', 3, 0.5)]);
  const bing = Stats.summarizeStudent([]);
  const [first, second] = Stats.schoolWeekly([jia, yi, bing]);
  near(first.value, 0.75);
  assert.equal(first.students, 2);
  assert.equal(second.value, null);
  assert.equal(second.students, 0);
});

test('真的 0% 要保留，不能當成沒有資料', () => {
  const zero = Stats.summarizeStudent([whole('DCCS', 1, 0)]);
  const full = Stats.summarizeStudent([whole('DCCS', 1, 1)]);
  const [week] = Stats.schoolWeekly([zero, full]);
  near(week.value, 0.5);
  assert.equal(week.students, 2);
});

test('第一個月對第二個月：只比兩個月都有成績的遊戲', () => {
  // 賽道攔截 0.6 → 0.8；漂浮泡泡只有第一個月有 0.2，不列入比較。
  const records = [whole('DCCS', 1, 0.6), whole('DCCS', 13, 0.8), whole('EFT', 2, 0.2)];
  const cycles = Stats.studentCycles(Stats.summarizeStudent(records));
  near(cycles.first, 0.6);
  near(cycles.second, 0.8);
  near(cycles.change, 0.2);
});

test('只有一個月有成績時，進步幅度是空的，不是 0', () => {
  const cycles = Stats.studentCycles(Stats.summarizeStudent([whole('DCCS', 1, 0.6)]));
  near(cycles.first, 0.6);
  assert.equal(cycles.second, null);
  assert.equal(cycles.change, null);
});

test('場域的前後比較只算兩個月都有成績的學生', () => {
  // 甲 0.6 → 0.8，乙 0.5 → 0.5，丙只做了第一個月 0.9（不列入）。
  // 第一個月 (0.6 + 0.5) ÷ 2 = 0.55，第二個月 (0.8 + 0.5) ÷ 2 = 0.65，進步 0.10。
  const jia = Stats.summarizeStudent([whole('DCCS', 1, 0.6), whole('DCCS', 13, 0.8)]);
  const yi = Stats.summarizeStudent([whole('DCCS', 1, 0.5), whole('DCCS', 13, 0.5)]);
  const bing = Stats.summarizeStudent([whole('DCCS', 1, 0.9)]);
  const cycles = Stats.schoolCycles([jia, yi, bing]);
  near(cycles.first, 0.55);
  near(cycles.second, 0.65);
  near(cycles.change, 0.1);
  assert.equal(cycles.students, 2);
});

test('五款遊戲各自比較，沒有人玩的那款是空的', () => {
  const jia = Stats.summarizeStudent([whole('DCCS', 1, 0.6), whole('DCCS', 13, 0.8), whole('IM', 1, 0.5), whole('IM', 13, 0.5)]);
  const games = Stats.schoolGames([jia]);
  assert.deepEqual(Array.from(games, (game) => game.gameId), ['DCCS', 'DAT', 'EFT', 'TGame', 'IM']);
  near(games[0].change, 0.2);
  assert.equal(games[1].first, null);
  assert.equal(games[1].students, 0);
  near(games[4].change, 0);
});

test('反應時間同樣只算單人，沒有紀錄的不當成 0', () => {
  const records = [
    whole('DCCS', 1, 0.5, { stats: { avgReactionMs: 1200 } }),
    whole('DCCS', 2, 0.5, { stats: { avgReactionMs: null } }),
    whole('DCCS', 3, 0.5, { stats: { avgReactionMs: 1800 } }),
  ];
  near(Stats.studentWeekly(Stats.summarizeStudent(records), { game: 'DCCS', metric: 'reactionMs' })[0], 1500);
});

test('第 25 次以後或不認得的遊戲直接略過', () => {
  // TGAME 是資料庫裡的寫法；API 一律回 TGame（backend/converters.py），遊戲代號照 shared/games.js。
  const summary = Stats.summarizeStudent([whole('DCCS', 25, 1), whole('PACMAN', 1, 1), whole('TGAME', 2, 1), whole('TGame', 1, 0.5)]);
  assert.deepEqual(Object.keys(summary.days), ['1']);
  near(summary.days[1].games.TGame.single.accuracy, 0.5);
});

// 以下三個是舊資料才會出現的情形，總覽要和逐日頁面（app.js）挑同一列。
test('舊資料的 stage 4、5 不算完整的一列，不會擋住前後半合併', () => {
  const records = [
    { gameType: 'DCCS', mode: 'single', currentDay: 1, startTime: '2026-09-28T03:00:00Z', stats: { stage: 5, accuracy: 0.4 } },
    { gameType: 'DCCS', mode: 'single', currentDay: 1, startTime: '2026-09-28T04:00:00Z',
      stats: { stage: 3, correctCount: 27, wrongCount: 3, questionCount: 30, levelAccuracy: '0.9,0.9,0.9' } },
    { gameType: 'DCCS', mode: 'single', currentDay: 1, startTime: '2026-09-28T04:20:00Z',
      stats: { stage: 6, correctCount: 5, wrongCount: 5, questionCount: 10, levelAccuracy: '0.5,0.5,0.5' } },
  ];
  near(Stats.summarizeStudent(records).days[1].games.DCCS.single.accuracy, 32 / 40);
});

test('沒有完整的一列也配不成對時，取關卡最高的一列，不是最晚的一列', () => {
  const records = [
    { gameType: 'EFT', mode: 'single', currentDay: 1, startTime: '2026-09-28T04:00:00Z', stats: { stage: 3, accuracy: 0.7 } },
    { gameType: 'EFT', mode: 'single', currentDay: 1, startTime: '2026-09-28T04:30:00Z', stats: null },
  ];
  near(Stats.summarizeStudent(records).days[1].games.EFT.single.accuracy, 0.7);
});

test('同一次有兩列完整成績時，有各關正確率的優先', () => {
  const records = [
    whole('EFT', 1, 0.9),
    { gameType: 'EFT', mode: 'single', currentDay: 1, startTime: '2026-09-28T05:30:00Z', stats: { stage: 6, accuracy: 0.5 } },
  ];
  near(Stats.summarizeStudent(records).days[1].games.EFT.single.accuracy, 0.9);
});

test('單獨顯示某個月的正確率時用那個月所有成績，進步幅度才只比成對的遊戲', () => {
  // 第一個月只玩賽道攔截 0.5；第二個月賽道攔截 0.5、漂浮泡泡 0.9。
  // 第二個月整體是 (0.5 + 0.9) ÷ 2 = 0.7；能比的只有賽道攔截，進步 0。
  const records = [whole('DCCS', 1, 0.5), whole('DCCS', 13, 0.5), whole('EFT', 13, 0.9)];
  const cycles = Stats.studentCycles(Stats.summarizeStudent(records));
  near(cycles.secondAll, 0.7);
  near(cycles.firstAll, 0.5);
  near(cycles.change, 0);
});

// 逐日頁面的卡片和總覽都用 playDetail 挑列。同分時挑哪一列只看資料，不看後端回傳的順序（#191）。
test('同分時取開始時間較晚的一列，和列的順序無關', () => {
  const early = { gameType: 'EFT', mode: 'single', currentDay: 1, sessionId: 'b', startTime: '2026-09-28T04:00:00Z',
    stats: { stage: 6, accuracy: 0.4, levelAccuracy: [1, 1, 1, 1, 1, 1] } };
  const late = { gameType: 'EFT', mode: 'double', currentDay: 1, sessionId: 'a', startTime: '2026-09-28T05:00:00Z',
    stats: { stage: 6, accuracy: 0.9, levelAccuracy: [1, 1, 1, 1, 1, 1] } };
  near(Stats.playDetail([early, late]).accuracy, 0.9);
  near(Stats.playDetail([late, early]).accuracy, 0.9);
  // 總覽一次只看一種模式，同樣取較晚的。
  const lateSingle = { ...late, mode: 'single' };
  near(Stats.summarizeStudent([early, lateSingle]).days[1].games.EFT.single.accuracy, 0.9);
  near(Stats.summarizeStudent([lateSingle, early]).days[1].games.EFT.single.accuracy, 0.9);
});

test('同一秒開始又同分時比 sessionId，和列的順序無關', () => {
  const row = (sessionId, accuracy) => ({ gameType: 'DCCS', mode: 'single', currentDay: 1, sessionId,
    startTime: '2026-09-28T04:00:00Z', stats: { stage: 3, accuracy } });
  const a = row('0b6f1c2e-0000-4000-8000-000000000001', 0.3);
  const b = row('0b6f1c2e-0000-4000-8000-000000000002', 0.7);
  near(Stats.playDetail([a, b]).accuracy, 0.7);
  near(Stats.playDetail([b, a]).accuracy, 0.7);
  near(Stats.summarizeStudent([b, a]).days[1].games.DCCS.single.accuracy, 0.7);
});

test('同一秒開始的兩筆前半，後半配 sessionId 較大的那筆', () => {
  const first = (sessionId, correctCount) => ({ gameType: 'EFT', mode: 'single', currentDay: 1, sessionId,
    startTime: '2026-09-28T04:00:00Z', stats: { stage: 3, correctCount, questionCount: 10, levelAccuracy: [0.5, 0.5, 0.5] } });
  const second = { gameType: 'EFT', mode: 'single', currentDay: 1, sessionId: 'z', startTime: '2026-09-28T04:30:00Z',
    stats: { stage: 6, correctCount: 10, questionCount: 10, levelAccuracy: [1, 1, 1] } };
  const rows = [first('a', 0), first('b', 10), second];
  near(Stats.playDetail(rows).accuracy, 1);              // (10 + 10) ÷ 20
  near(Stats.playDetail(rows.slice().reverse()).accuracy, 1);
});

test('逐日卡片：前後半合併成第 1～6 關；配不到前半的後半，各關正確率對到第 4～6 關', () => {
  const first = { mode: 'single', startTime: '2026-09-28T04:00:00Z',
    stats: { stage: 3, correctCount: 9, questionCount: 10, duration: 1000, levelAccuracy: [0.9, 0.8, 0.7] } };
  const second = { mode: 'single', startTime: '2026-09-28T05:00:00Z',
    stats: { stage: 6, correctCount: 15, questionCount: 30, duration: 2000, levelAccuracy: [0.6, 0.5, 0.4] } };
  const merged = Stats.playDetail([second, first]);
  assert.equal(merged.reached, 6);
  assert.deepEqual(Array.from(merged.levelAccuracy), [0.9, 0.8, 0.7, 0.6, 0.5, 0.4]);
  assert.equal(merged.duration, 3000);
  assert.equal(merged.questionCount, 40);
  near(merged.accuracy, 24 / 40);

  // 前半是雙人，配不起來：後半單獨被選中，前 3 關不知道。
  const lone = Stats.playDetail([{ ...first, mode: 'double' }, second]);
  assert.deepEqual(Array.from(lone.levelAccuracy), [null, null, null, 0.6, 0.5, 0.4]);
  assert.equal(Stats.isSecondHalf(second), true);
  assert.equal(Stats.playDetail([]), null);
});
