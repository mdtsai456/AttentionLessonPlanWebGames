// 單一玩家賽道。建構子接收所有狀態，以建立雙人模式的獨立實例。
// 每關使用固定素材。換關前，等待目前題目離場。題目產生時固定其屬性。
import { CONFIG } from '../config.js';
import { Valve } from './valve.js';
import { createTarget, stepTarget, hasReachedZ } from './target.js';
import { ruleForValve, isCorrect } from './rules.js';
import { createTrialGenerator, buildLevelDeck } from './trialGen.js';
import { drawSprite } from '../render/road.js';
import { targetSizeAt } from '../render/projection.js';

export class Track {
  /**
   * @param {{manifest: object, images: Map<string, HTMLImageElement>, input: object,
   *          viewport: {x:number,y:number,w:number,h:number}, rng: () => number, stats: object,
   *          sessionSeconds: number,
   *          progressSide?: 'left'|'right', startLevelIdx?: number, paintHud: ReturnType<import('../render/hud.js').createHudPainter>}} opts
   *   startLevelIdx：同一個課次已完成前半時從第 4 關（startLevelIdx = 3）開始，
   *   場次時間從第 3 關結束接著算；分數與題號照常從 0 開始。
   */
  constructor({
    manifest,
    images,
    input,
    viewport,
    rng,
    stats,
    sessionSeconds,
    progressSide = 'left',
    startLevelIdx = 0,
    paintHud,
  }) {
    this._paintHud = paintHud;
    this.manifest = manifest;
    this.images = images;
    this.input = input;
    this.viewport = viewport;
    this.stats = stats;
    this.sessionSeconds = sessionSeconds;
    this.progressSide = progressSide;

    this.levels = manifest.levels;
    this.trialGen = createTrialGenerator(rng);

    // 每關平均分配場次時間。一律用這一場的 sessionSeconds，不讀 CONFIG.SESSION_SECONDS：
    // 否則縮短場次時關卡步調不跟著縮。
    this._levelSeconds = sessionSeconds / this.levels.length;

    // 前面幾關視為已經玩完，場次時間從那幾關結束接著算。
    this._score = 0;
    this._elapsed = startLevelIdx * this._levelSeconds;
    this._levelIdx = startLevelIdx;
    this._levelElapsed = 0;

    this._tickTimer = 0;
    this._showTick = false;

    // 每道閥第一次按鍵的時間，以 target.ageMs 為共同基準，每次出題時重置。ageMs 是遊戲內時間，
    // 不要改用牆上時鐘：分頁在背景或暫停的時間不能算進按鍵時間。
    this._shapeFirstPressAgeMs = null;
    this._objectFirstPressAgeMs = null;
    // 這一題出現後跳過離開詢問（markSeenUntimed）。
    this._seenUntimed = false;

    this._currentTrialIndex = -1;
    // 每題的兩道閥皆答對才算答對。逐閥記錄判定，逐題計分並顯示 ✓。
    this._trialAllCorrect = true;

    // 每關只建立一次固定素材組。
    this._levelDeck = buildLevelDeck(manifest, this.levels[this._levelIdx]);

    this._spawnTrial();
  }

  get score() {
    return this._score;
  }

  get elapsed() {
    return this._elapsed;
  }

  /** 目前關卡序號（1..N）。 */
  get currentLevelNo() {
    return this.levels[this._levelIdx].levelNo;
  }

  _spawnTrial() {
    const level = this.levels[this._levelIdx];
    const trial = this.trialGen.next(level, this._levelDeck);

    this._shapeFirstPressAgeMs = null;
    this._objectFirstPressAgeMs = null;
    this._seenUntimed = false;
    this._trialAllCorrect = true;
    this._currentTrialIndex += 1;

    // 目標移動期間可能達到換關時間，因此在此固定判定屬性。
    this._trialLevelNo = level.levelNo;
    this._trialObjectRule = level.objectRule;
    this._target = createTarget(trial.target, CONFIG.Z_SPAWN);
    this._valveShape = new Valve({ items: trial.shapeItems, direction: -1, z: CONFIG.Z_VALVE_SHAPE, kind: 'shape' });
    this._valveObject = new Valve({ items: trial.objectItems, direction: 1, z: CONFIG.Z_VALVE_OBJECT, kind: 'object' });
  }

  /** 學生可能不計時地看過目前這一題：還沒轉過的閥不再記第一次按鍵的時間，已經轉過的照算。 */
  markSeenUntimed() {
    this._seenUntimed = true;
  }

  _judge(valve, target) {
    const rule = ruleForValve(valve, this._trialObjectRule);
    const answer = valve.answer();
    const correct = isCorrect(rule, target, answer);
    const firstPressAgeMs =
      valve.kind === 'shape' ? this._shapeFirstPressAgeMs : this._objectFirstPressAgeMs;

    // 不記 rtMs（目標出生到判定）：它由 Z_SPAWN／TARGET_SPEED 決定，每題都一樣。
    const firstInputMs = firstPressAgeMs === null ? null : Math.round(firstPressAgeMs);
    // 漏答：該轉而沒轉過，記這道閥給的整段時間。一開始就停在正確選項、不必轉的不算漏答。
    const missedMs = firstInputMs === null && !correct && !this._seenUntimed ? Math.round(target.ageMs) : null;

    this.stats.record({
      trialIndex: this._currentTrialIndex,
      level: this._trialLevelNo,
      valveKind: valve.kind,
      rule,
      answerId: answer.id,
      correct,
      firstInputMs,
      missedMs,
    });

    if (!correct) this._trialAllCorrect = false;
  }

  /** 兩道閥都判定完，結算這一題。全對才得分並顯示 ✓。 */
  _finishTrial() {
    const correct = this._trialAllCorrect;
    this.stats.recordTrial({
      trialIndex: this._currentTrialIndex,
      level: this._trialLevelNo,
      correct,
    });
    // 用 globalThis：引擎也在 Node 單元測試裡跑，那裡沒有 window。
    globalThis.WebGameAudio?.[correct ? 'playCorrect' : 'playWrong']?.();
    if (correct) {
      this._score += 1;
      this._showTick = true;
      this._tickTimer = CONFIG.TICK_FEEDBACK_SECONDS;
    }
  }

  /** 這一關的時間到了就換下一關（最後一關除外），保留等題目離場時多用的時間。 */
  _advanceLevelIfDue() {
    if (this._levelElapsed < this._levelSeconds || this._levelIdx === this.levels.length - 1) return;
    this._levelIdx += 1;
    this._levelElapsed -= this._levelSeconds;
    this._levelDeck = buildLevelDeck(this.manifest, this.levels[this._levelIdx]);
  }

  update(dt) {
    this._elapsed += dt;
    this._levelElapsed += dt;

    if (this._tickTimer > 0) {
      this._tickTimer -= dt;
      if (this._tickTimer <= 0) {
        this._tickTimer = 0;
        this._showTick = false;
      }
    }

    const shapePresses = this.input.takePresses('rotateShape');
    const objectPresses = this.input.takePresses('rotateObject');
    const target = this._target;

    // 先完成既有轉動動畫並判定答案。本幀的新按鍵在下一幀才開始轉動，
    // 避免目標通過時，新的按鍵移動仍在中央的正確答案。
    this._valveShape.update(dt);
    this._valveObject.update(dt);

    stepTarget(target, dt, CONFIG.TARGET_SPEED);

    if (!target.passedShape && hasReachedZ(target, CONFIG.Z_VALVE_SHAPE)) {
      target.passedShape = true;
      this._judge(this._valveShape, target);
    }

    if (!target.passedObject && hasReachedZ(target, CONFIG.Z_VALVE_OBJECT)) {
      target.passedObject = true;
      this._judge(this._valveObject, target);
      this._finishTrial();
    }

    // 本幀按鍵在判定之後才記錄：它們下一幀才開始轉，不影響本幀答案，
    // 也就不能算進剛判定那道閥的 firstInputMs。
    // 時間以移動後的 target.ageMs 為準，與判定共用時間基準。
    if (shapePresses > 0 && this._shapeFirstPressAgeMs === null && !this._seenUntimed) {
      this._shapeFirstPressAgeMs = target.ageMs;
    }
    if (objectPresses > 0 && this._objectFirstPressAgeMs === null && !this._seenUntimed) {
      this._objectFirstPressAgeMs = target.ageMs;
    }

    this._valveShape.step(shapePresses);
    this._valveObject.step(objectPresses);

    // 題目離場才換關。換關時先產生新關卡的第一題，dccs.js 隨後暫停並顯示過關畫面。
    if (hasReachedZ(target, 0)) {
      this._advanceLevelIfDue();
      this._spawnTrial();
    }
  }

  _drawTarget(ctx) {
    const { frame, content, z } = this._target;
    drawSprite(ctx, this.images.get(frame.id), z, 0, this.viewport, {
      size: targetSizeAt(z, this.viewport),
      inner: this.images.get(content.id),
    });
  }

  _drawValve(ctx, valve) {
    for (const { item, lane } of valve.slots()) {
      drawSprite(ctx, this.images.get(item.id), valve.z, lane, this.viewport);
    }
  }

  render(ctx) {
    this._drawValve(ctx, this._valveShape);
    this._drawValve(ctx, this._valveObject);
    this._drawTarget(ctx);

    this._paintHud(ctx, this.viewport, {
      score: this._score,
      elapsed: this._elapsed,
      total: this.sessionSeconds,
      level: this.currentLevelNo,
      remaining: Math.max(0, this._levelSeconds - this._levelElapsed),
      showTick: this._showTick,
      progressSide: this.progressSide,
    });
  }
}
