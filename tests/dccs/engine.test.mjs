// 遊戲引擎的 Node 單元測試，不需要瀏覽器。
//
// 執行（根目錄）：npm run test:unit

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

async function readJson(name) {
  return JSON.parse(await readFile(new URL(`../../DCCS/${name}`, import.meta.url), 'utf8'));
}

async function loadEngine() {
  const base = new URL('../../DCCS/js/', import.meta.url).href;
  const [{ Track }, trialGen, { createStats }, { CONFIG }] = await Promise.all([
    import(`${base}game/track.js`),
    import(`${base}game/trialGen.js`),
    import(`${base}game/stats.js`),
    import(`${base}config.js`),
  ]);
  return { Track, trialGen, createStats, CONFIG };
}

// 固定種子的亂數，讓每次跑出同一場。
function seededRng(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

// 假鍵盤：排定的按鍵在下一次 update 被取走。
function fakeInput() {
  const queued = { rotateShape: 0, rotateObject: 0 };
  return {
    queue(action, count = 1) {
      queued[action] += count;
    },
    takePresses(action) {
      const count = queued[action];
      queued[action] = 0;
      return count;
    },
  };
}

function makeTrack(engine, manifest, input, sessionSeconds, extra = {}) {
  const stats = engine.createStats();
  const track = new engine.Track({
    manifest,
    images: new Map(),
    input,
    viewport: { x: 0, y: 0, w: 1280, h: 720 },
    rng: seededRng(12345),
    stats,
    sessionSeconds,
    ...extra,
  });
  return { track, stats };
}

test('manifest.json 的關卡與 levels.json 一致，且六關都可出題', async () => {
  const [levelsConfig, manifest] = await Promise.all([
    readJson('levels.json'),
    readJson('manifest.json'),
  ]);
  const { trialGen } = await loadEngine();

  assert.equal(manifest.levels.length, 6);
  assert.equal(levelsConfig.levels.length, manifest.levels.length);
  levelsConfig.levels.forEach((level, index) => {
    const generated = manifest.levels[index];
    for (const [key, value] of Object.entries(level)) {
      assert.deepEqual(generated[key], value, `第 ${index + 1} 關 ${key} 與 levels.json 不符`);
    }
  });

  for (const level of manifest.levels) {
    const deck = trialGen.buildLevelDeck(manifest, level);
    const trial = trialGen.createTrialGenerator(seededRng(1)).next(level, deck);
    assert.equal(trial.shapeItems.length, level.shapeCount);
    assert.equal(trial.objectItems.length, level.objectCount);
  }
});

test('類別關：閥上固定是各類別的代表圖，目標是代表圖以外的圖，整袋出完前不重複', async () => {
  const manifest = await readJson('manifest.json');
  const { trialGen } = await loadEngine();
  const levels = manifest.levels.filter((level) => level.objectRule === 'category');
  assert.equal(levels.length, 2);
  for (const level of levels) {
    const images = level.sourceCategories.map((id) => manifest.categories.find((category) => category.id === id).images);
    const representatives = images.map(([first]) => first.id).sort();
    const targets = images.flatMap(([, ...rest]) => rest.map((image) => image.id)).sort();
    const deck = trialGen.buildLevelDeck(manifest, level);
    const generator = trialGen.createTrialGenerator(seededRng(7));
    for (let round = 0; round < 3; round += 1) {
      const seen = targets.map(() => {
        const { target, objectItems } = generator.next(level, deck);
        assert.deepEqual(objectItems.map((item) => item.id).sort(), representatives);
        // 恰好一個選項和目標同類別。
        assert.equal(objectItems.filter((item) => item.categoryId === target.content.categoryId).length, 1);
        return target.content.id;
      });
      assert.deepEqual(seen.sort(), targets);
    }
  }
});

test('整場跑完會到第 6 關，最後一關有題目且有記錄', async () => {
  const manifest = await readJson('manifest.json');
  const engine = await loadEngine();
  const sessionSeconds = engine.CONFIG.SESSION_SECONDS;
  const { track, stats } = makeTrack(engine, manifest, fakeInput(), sessionSeconds);

  const dt = engine.CONFIG.FIXED_DT;
  while (track.elapsed < sessionSeconds) track.update(dt);

  const summary = stats.summary();
  assert.equal(summary.stage, 6);
  assert.equal(summary.levelsPlayed, '1,2,3,4,5,6');
  const level6Trials = stats.trials().filter((trial) => trial.level === 6);
  // 每關 60 秒、每題約 5.4 秒，第 6 關至少要有好幾題。
  assert.ok(level6Trials.length >= 5, `第 6 關只有 ${level6Trials.length} 題`);
});

test('判定當幀的按鍵不影響答案，也不得算進該題的 firstInputMs', async () => {
  const manifest = await readJson('manifest.json');
  const engine = await loadEngine();
  const input = fakeInput();
  const { track, stats } = makeTrack(engine, manifest, input, engine.CONFIG.SESSION_SECONDS);
  const dt = engine.CONFIG.FIXED_DT;
  const speed = engine.CONFIG.TARGET_SPEED;

  for (const [valveKey, action, zKey, passedKey] of [
    ['_valveShape', 'rotateShape', 'Z_VALVE_SHAPE', 'passedShape'],
    ['_valveObject', 'rotateObject', 'Z_VALVE_OBJECT', 'passedObject'],
  ]) {
    // 推進到「下一次 update 就會通過這道閥」的那一幀。
    while (track._target.z - speed * dt > engine.CONFIG[zKey]) track.update(dt);
    assert.equal(track._target[passedKey], false);

    const valve = track[valveKey];
    const answerBefore = valve.answer();
    const trialIndex = track._currentTrialIndex;
    input.queue(action, 1);
    track.update(dt);

    assert.equal(track._target[passedKey], true, '這一幀應該完成判定');
    const row = stats.rows().find((item) =>
      item.trialIndex === trialIndex && item.valveKind === valve.kind);
    assert.ok(row, `${valve.kind} 閥沒有判定紀錄`);
    assert.equal(row.answerId, answerBefore.id, '判定當幀的按鍵改變了答案');
    assert.equal(row.firstInputMs, null, '判定後才生效的按鍵被算進 firstInputMs');
    // 這一下照樣排入轉動，下一幀才開始轉（刻意行為）。
    assert.equal(valve.pendingSteps, 1);
  }
});

// 該轉而沒轉（漏答）記這道閥給的整段時間；一開始就停在正確選項、不必轉的不算漏答。
test('沒轉過而答錯的閥，用目標出現到判定的時間算進 avgReactionMs；不必轉的不算', async () => {
  const manifest = await readJson('manifest.json');
  const engine = await loadEngine();
  const { track, stats } = makeTrack(engine, manifest, fakeInput(), engine.CONFIG.SESSION_SECONDS);
  const { FIXED_DT, TARGET_SPEED, Z_SPAWN, Z_VALVE_SHAPE, Z_VALVE_OBJECT } = engine.CONFIG;
  while (stats.trials().length < 10) track.update(FIXED_DT);

  const rows = stats.rows();
  const missed = rows.filter((row) => !row.correct);
  assert.ok(missed.length > 0 && missed.length < rows.length, '不轉時要有對有錯，兩種情況才都測到');
  const limits = missed.map(({ valveKind }) =>
    (Z_SPAWN - (valveKind === 'shape' ? Z_VALVE_SHAPE : Z_VALVE_OBJECT)) / TARGET_SPEED * 1000);
  const expected = limits.reduce((sum, value) => sum + value, 0) / limits.length;
  const { avgReactionMs } = stats.summary();
  assert.ok(Math.abs(avgReactionMs - expected) <= FIXED_DT * 1000 + 1, `${avgReactionMs}，預期約 ${expected}`);
});

test('漏答的那道閥跳過離開詢問時不算進 avgReactionMs', async () => {
  const manifest = await readJson('manifest.json');
  const engine = await loadEngine();
  const { track, stats } = makeTrack(engine, manifest, fakeInput(), engine.CONFIG.SESSION_SECONDS);
  while (stats.trials().length < 10) {
    track.markSeenUntimed();
    track.update(engine.CONFIG.FIXED_DT);
  }
  assert.ok(stats.rows().some((row) => !row.correct));
  assert.equal(stats.summary().avgReactionMs, null);
});

// 同一個課次已完成前半：從第 4 關開始，只玩第 4～6 關。
test('Track 從第 4 關開始（startLevelIdx），時間從第 3 關結束接著算，levelAccuracy 只有第 4～6 關', async () => {
  const manifest = await readJson('manifest.json');
  const engine = await loadEngine();
  const sessionSeconds = engine.CONFIG.SESSION_SECONDS;
  const levelSeconds = sessionSeconds / manifest.levels.length;
  const { track, stats } = makeTrack(engine, manifest, fakeInput(), sessionSeconds, { startLevelIdx: 3 });

  assert.equal(track.currentLevelNo, 4);
  assert.equal(track.elapsed, 3 * levelSeconds);
  assert.equal(track.score, 0);
  assert.equal(track._trialLevelNo, 4, '第一題應該出第 4 關的題');
  assert.equal(track._currentTrialIndex, 0, '題號從 0 開始');

  const dt = engine.CONFIG.FIXED_DT;
  while (track.elapsed < sessionSeconds) track.update(dt);

  const summary = stats.summary();
  assert.equal(summary.levelsPlayed, '4,5,6');
  assert.equal(summary.stage, 6);
  assert.equal(summary.levelAccuracy.length, 3);
  for (const [index, level] of [4, 5, 6].entries()) {
    const levelTrials = stats.trials().filter((trial) => trial.level === level);
    assert.ok(levelTrials.length > 0, `第 ${level} 關沒有題目`);
    const expected = levelTrials.filter((trial) => trial.correct).length / levelTrials.length;
    assert.equal(summary.levelAccuracy[index], expected, `levelAccuracy 第 ${index + 1} 個值應該是第 ${level} 關`);
  }
  assert.equal(summary.questionCount, stats.trials().length);
});

test('Track 沒給 startLevelIdx 時照舊從第 1 關、時間 0 開始', async () => {
  const manifest = await readJson('manifest.json');
  const engine = await loadEngine();
  const sessionSeconds = engine.CONFIG.SESSION_SECONDS;
  const { track } = makeTrack(engine, manifest, fakeInput(), sessionSeconds);
  assert.equal(track.currentLevelNo, 1);
  assert.equal(track.elapsed, 0);
  assert.equal(track.score, 0);
  assert.equal(track._currentTrialIndex, 0);
});

test('stats 的 levelAccuracy 從第一個有玩的關卡連續取到最後一關', async () => {
  const engine = await loadEngine();
  const stats = engine.createStats();
  const answers = { 4: [true, false], 5: [true, true, true, false], 6: [false] };
  let trialIndex = 0;
  for (const [level, results] of Object.entries(answers)) {
    for (const correct of results) {
      stats.recordTrial({ trialIndex: trialIndex++, level: Number(level), correct });
    }
  }
  assert.deepEqual(stats.summary().levelAccuracy, [0.5, 0.75, 0]);

  // 中間缺一關就停在缺的那一關之前（和從第 1 關開始時一樣）。
  const gap = engine.createStats();
  gap.recordTrial({ trialIndex: 0, level: 4, correct: true });
  gap.recordTrial({ trialIndex: 1, level: 6, correct: true });
  assert.deepEqual(gap.summary().levelAccuracy, [1]);

  assert.deepEqual(engine.createStats().summary().levelAccuracy, []);
});

// #187：第 3 關的檢查點可能在第 4、5 關才再存一次（中場送失敗後離開）。summary(3) 只算到第 3 關，
// 什麼時候組都和中場那一份一樣，不會把後面幾關的作答算進第 3 關。
test('summary(stage) 只算到那一關，之後的作答不算進去', async () => {
  const engine = await loadEngine();
  const stats = engine.createStats();
  let trialIndex = 0;
  const play = (level, correct, firstInputMs) => {
    stats.record({ trialIndex, level, rule: 'frame', correct, firstInputMs });
    stats.recordTrial({ trialIndex: trialIndex++, level, correct });
  };
  play(1, true, 400);
  play(2, true, 500);
  play(3, false, 600);
  const midway = stats.summary(3);
  play(4, false, 900);
  play(4, false, 900);
  assert.deepEqual(stats.summary(3), midway);
  assert.equal(midway.stage, 3);
  assert.equal(midway.questionCount, 3);
  assert.equal(midway.levelsPlayed, '1,2,3');
  assert.deepEqual(midway.levelAccuracy, [1, 1, 0]);
  assert.equal(midway.avgReactionMs, 500);
  // 不給關卡時照舊算全部。
  assert.equal(stats.summary().questionCount, 5);
  assert.equal(stats.summary().stage, 4);
});
