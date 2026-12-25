// 老師平台共用的顯示小工具（Teacher_platform/format.js）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { SITE_ROOT } from '../support/site.mjs';

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(SITE_ROOT, 'Teacher_platform', 'format.js'), 'utf8'), { window });
const { escapeHtml, reactionLabel, taipeiTime } = window.WebGameTeacherFormat;

test('ISO 8601 UTC 時間（結尾帶 Z）換成台灣時間（UTC+8），跨日也對', () => {
  assert.equal(taipeiTime('2026-07-01T03:40:00Z'), '2026-07-01 11:40:00');
  assert.equal(taipeiTime('2026-07-01T23:30:00Z'), '2026-07-02 07:30:00');
  assert.equal(taipeiTime('2026-07-01T23:30:59Z', { seconds: false }), '2026-07-02 07:30');
});

test('空值回空字串，由呼叫端決定顯示什麼；看不懂的字串原樣回傳', () => {
  for (const empty of ['', null, undefined, 0]) assert.equal(taipeiTime(empty), '');
  assert.equal(taipeiTime('', { seconds: false }), '');
  assert.equal(taipeiTime('不是時間'), '不是時間');
});

test('escapeHtml 跳脫五個特殊字元', () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  assert.equal(escapeHtml(3), '3');
});

test('reactionLabel：只有指令出擊叫「平均任務用時」', () => {
  assert.equal(reactionLabel('IM'), '平均任務用時');
  for (const game of ['DAT', 'DCCS', 'EFT', 'TGame', 'all']) assert.equal(reactionLabel(game), '平均反應時間');
});
