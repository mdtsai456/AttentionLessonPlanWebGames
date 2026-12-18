// 療程趨勢的數字、刻度與空天分段。顯示文字要和遊戲卡同一套。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { SITE_ROOT } from "../site.mjs";

const window = {};
vm.runInNewContext(fs.readFileSync(`${SITE_ROOT}/Teacher_platform/course-chart.js`, "utf8"), { window });
const chart = window.WebGameCourseChart;
// vm 裡建立的物件原型不同，比對前先複製成本地物件。
const local = (value) => JSON.parse(JSON.stringify(value));

test("正確率、時間、題數的顯示和空值", () => {
  assert.deepEqual(local(chart.metricPoint({ accuracy: 0.9 }, "accuracy")), { value: 90, text: "90%" });
  assert.deepEqual(local(chart.metricPoint({ accuracy: 0 }, "accuracy")), { value: 0, text: "0%" });
  assert.deepEqual(local(chart.metricPoint({ accuracy: 85 }, "accuracy")), { value: 85, text: "85%" });
  assert.equal(chart.metricPoint({ accuracy: null }, "accuracy"), null);
  assert.equal(chart.metricPoint(null, "accuracy"), null);

  assert.deepEqual(local(chart.metricPoint({ duration: 12500 }, "duration")), { value: 12.5, text: "12.5 秒" });
  assert.deepEqual(local(chart.metricPoint({ duration: 0 }, "duration")), { value: 0, text: "0.0 秒" });
  assert.equal(chart.metricPoint({ duration: null }, "duration"), null);
  assert.deepEqual(local(chart.metricPoint({ avgReactionMs: 800 }, "reaction")), { value: 0.8, text: "0.8 秒" });

  assert.deepEqual(local(chart.metricPoint({ questionCount: 40 }, "count")), { value: 40, text: "40" });
  assert.equal(chart.metricPoint({ questionCount: null }, "count"), null);
  assert.deepEqual(local(chart.metricPoint({ aimRatio: 0.5 }, "aim")), { value: 50, text: "50%" });
  assert.deepEqual(local(chart.metricPoint({ focusMs: 3200 }, "focus")), { value: 3.2, text: "3.2 秒" });
});

test("錯誤率優先用總題數，沒有總題數才用答對加答錯", () => {
  const withTotal = { questionCount: 40, correctCount: 36, wrongCount: 4 };
  assert.deepEqual(local(chart.metricPoint(withTotal, "error")), { value: 10, text: "10%" });
  const fromCounts = { correctCount: 3, wrongCount: 1 };
  assert.deepEqual(local(chart.metricPoint(fromCounts, "error")), { value: 25, text: "25%" });
  assert.equal(chart.metricPoint({ correctCount: 3 }, "error"), null);
});

test("選單項目跟著遊戲走", () => {
  const names = (gameId) => chart.metricsFor(gameId).map((metric) => metric.name);
  assert.deepEqual(local(names("DCCS")), ["遊玩時間", "平均反應時間", "正確率", "錯誤率", "總題數"]);
  assert.deepEqual(local(names("InstructionGame")), ["遊玩時間", "平均反應時間", "正確率", "錯誤率"]);
  assert.deepEqual(local(names("DAT")), [
    "遊玩時間", "平均反應時間", "正確率", "錯誤率", "總題數", "準心對準時長比", "專心時間",
  ]);
});

test("百分比刻度固定，時間刻度跟著最大值", () => {
  assert.deepEqual(local(chart.axisScale([90, null, 40], "percent")), { top: 100, ticks: [0, 50, 100] });
  assert.deepEqual(local(chart.axisScale([12.5, 40], "seconds")), { top: 50, ticks: [0, 25, 50] });
  assert.deepEqual(local(chart.axisScale([], "count")), { top: 10, ticks: [0, 5, 10] });
  assert.equal(chart.formatTick(25, "seconds"), "25 秒");
  assert.equal(chart.formatTick(0, "percent"), "0%");
});

test("空天把線拆成兩段，天數從 1 起算", () => {
  const parts = chart.trendSegments([90, null, null, 80]);
  assert.deepEqual(local(parts), [
    [{ day: 1, value: 90 }],
    [{ day: 4, value: 80 }],
  ]);
});

test("座標換算落在第 1 天，圖外不算", () => {
  assert.equal(chart.dayIndex(chart.CHART.m.l, 100), 1);
  assert.equal(chart.dayIndex(0, 100), null);
  assert.equal(chart.dayIndex(chart.CHART.m.l, 0), null);
});

test("淺色是同一色往白混，不是原色", () => {
  const light = chart.pale("#2563eb");
  assert.match(light, /^rgb\(\d+, \d+, \d+\)$/);
  assert.notEqual(light, "rgb(37, 99, 235)");
});

test("未知的數據會直接失敗", () => {
  assert.throws(() => chart.metricPoint({ accuracy: 1 }, "nope"), /未知的療程數據/);
});
