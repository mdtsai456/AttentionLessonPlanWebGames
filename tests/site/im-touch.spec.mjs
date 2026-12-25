// #277 指令出擊在沒有鍵盤的平板上也要能玩：點房間地板小狗就走過去（走近才看得到放置點），
// 點物品、空位或門互動；題目卡的操作提示跟著輸入方式換句。三種題型都不用鍵盤完成一次。
/* global renderRoom, startGame, state -- IM/app.js 的頂層變數與函式，在 page.evaluate 裡讀 */
import { test, expect } from "@playwright/test";
import { STUDENT, loginAs, leaveDialog } from "../support/helpers.mjs";

const GAME = "IM/single.html";
const TAKE = { id: "T1", displayText: "請拿取蘋果", problemType: "Take", targetItems: ["apple"], targetRoom: "None" };
const GOTO = { id: "G1", displayText: "請前往浴室", problemType: "GoTo", targetItems: [], targetRoom: "Bathroom" };
const PLACE = { id: "P1", displayText: "請把書放到書房", problemType: "Place", targetItems: ["book"], targetRoom: "Study" };

/** 開遊戲，換成只有 question 這一題的一局，停在題目卡。頁面收到的按鍵都記在 window.keysSeen。 */
async function openWith(page, question) {
  await loginAs(page, STUDENT);
  await page.addInitScript(() => {
    window.keysSeen = [];
    document.addEventListener("keydown", (event) => window.keysSeen.push(event.code), true);
  });
  await page.goto(GAME);
  await page.waitForFunction(() => typeof state !== "undefined" && state.task && state.rooms.length);
  await page.evaluate((question) => {
    state.questions = [question];
    startGame();
  }, question);
  await expect(page.locator("#problem-panel")).toBeVisible();
}

/**
 * 把起點房間 (0,0) 改成固定版面：只留指定的門、放置點只放 items 指定的物品。
 * rooms 可以順便指定房間類型，例如 { "0,1": "Bathroom" }。
 */
async function fixStartRoom(page, { doors = [], items = {}, playerX = 50, rooms = {} } = {}) {
  await page.evaluate(({ doors, items, playerX, rooms }) => {
    Object.entries(rooms).forEach(([at, type]) => {
      const [row, col] = at.split(",").map(Number);
      state.rooms[row][col].type = type;
    });
    const room = state.rooms[0][0];
    Object.assign(room, { hasLeft: false, hasUp: false, hasDown: false, hasRight: doors.includes("right") });
    if (room.hasRight) state.rooms[0][1].hasLeft = true;
    room.zones.forEach((zone) => { zone.item = items[zone.id] || null; });
    state.playerX = playerX;
    renderRoom();
  }, { doors, items, playerX, rooms });
}

/** 房間地板上、水平位置在 percent% 的那一點（放置點下面、沒有門也沒有按鈕的地方）。 */
async function floorPoint(page, percent) {
  const box = await page.locator("#bg").boundingBox();
  return { x: box.x + (box.width * percent) / 100, y: box.y + box.height * 0.92 };
}

async function centre(page, selector) {
  const box = await page.locator(selector).boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

const playerX = (page) => page.evaluate(() => state.playerX);
/** 小狗走到 percent% 附近並停下來。 */
const arrivedAt = (page, percent) => page.waitForFunction(
  (percent) => Math.abs(state.playerX - percent) <= 1.5 && state.walkTarget === null, percent, { timeout: 6000 });
const zone = (page, id) => page.locator(`#zones .zone[data-zone="${id}"]`);

test.describe("觸控（沒有鍵盤的平板）", () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

  const tap = async (page, point) => page.touchscreen.tap(point.x, point.y);
  const tapFloor = async (page, percent) => tap(page, await floorPoint(page, percent));
  const begin = async (page) => {
    await page.locator("#start-stage-btn").tap();
    await page.waitForFunction(() => state.stageLive && !state.busy);
  };

  test("拿取題：點地板走過去，走近才看得到物品，點它拿取就過關", async ({ page }) => {
    await openWith(page, TAKE);
    await begin(page);
    await fixStartRoom(page, { items: { ZoneD: "apple" }, playerX: 30 });
    // 離得遠：物品看不到。
    await expect(zone(page, "ZoneD")).not.toHaveClass(/is-near/);
    await expect(zone(page, "ZoneD").locator("img")).toHaveCSS("opacity", "0");

    await tapFloor(page, 80);
    await arrivedAt(page, 80);
    await expect(zone(page, "ZoneD")).toHaveClass(/is-near/);
    await expect(zone(page, "ZoneD").locator("img")).toHaveCSS("opacity", "1");

    await tap(page, await centre(page, '#zones .zone[data-zone="ZoneD"]'));
    await page.waitForFunction(() => state.stageResults.length === 1);
    expect(await page.evaluate(() => ({ passed: state.stageResults[0].passed, score: state.score })))
      .toEqual({ passed: true, score: 1 });
    expect(await page.evaluate(() => window.keysSeen)).toEqual([]);
  });

  test("前往題：點地板走過去，再點門進入目標房間就過關", async ({ page }) => {
    await openWith(page, GOTO);
    await begin(page);
    await fixStartRoom(page, { doors: ["right"], playerX: 20, rooms: { "0,0": "Kitchen", "0,1": "Bathroom" } });

    await tapFloor(page, 55);
    await arrivedAt(page, 55);
    await tap(page, await centre(page, '#doors .door[data-dir="right"]'));
    await page.waitForFunction(() => state.stageResults.length === 1, null, { timeout: 8000 });
    expect(await page.evaluate(() => ({ passed: state.stageResults[0].passed, col: state.col })))
      .toEqual({ passed: true, col: 1 });
    expect(await page.evaluate(() => window.keysSeen)).toEqual([]);
  });

  test("放置題：點物品拿起來，點地板走到空位旁，點空位放下就過關", async ({ page }) => {
    await openWith(page, PLACE);
    await begin(page);
    await fixStartRoom(page, { items: { ZoneC: "book" }, playerX: 50, rooms: { "0,0": "Study" } });

    await tapFloor(page, 22);
    await arrivedAt(page, 22);
    await tap(page, await centre(page, '#zones .zone[data-zone="ZoneC"]'));
    await page.waitForFunction(() => state.bag.length === 1);
    // 拿起來還不算過關。
    expect(await page.evaluate(() => state.stageResults.length)).toBe(0);

    await tapFloor(page, 80);
    await arrivedAt(page, 80);
    // 走近了，空位才畫出虛線框。
    await expect(zone(page, "ZoneD")).toHaveClass(/is-near/);
    await tap(page, await centre(page, '#zones .zone[data-zone="ZoneD"]'));
    await page.waitForFunction(() => state.stageResults.length === 1);
    expect(await page.evaluate(() => ({ passed: state.stageResults[0].passed, bag: state.bag.length })))
      .toEqual({ passed: true, bag: 0 });
    expect(await page.evaluate(() => window.keysSeen)).toEqual([]);
  });

  for (const [question, hint] of [
    [TAKE, "點一下要去的地方走過去，點物品拿起來"],
    [GOTO, "點一下要去的地方走過去，點門進入正確房間"],
    [PLACE, "先點物品拿起來，走到目標房間再點空位放下"],
  ]) {
    test(`題目卡的提示寫觸控的操作，不提鍵盤（${question.problemType}）`, async ({ page }) => {
      await openWith(page, question);
      await expect(page.locator("#problem-hint")).toHaveText(hint);
    });
  }
});

test.describe("滑鼠與鍵盤", () => {
  const begin = async (page) => {
    await page.locator("#start-stage-btn").click();
    await page.waitForFunction(() => state.stageLive && !state.busy);
  };
  const clickFloor = async (page, percent) => {
    const point = await floorPoint(page, percent);
    await page.mouse.click(point.x, point.y);
  };

  for (const [question, hint] of [
    [TAKE, "靠近物品按空白鍵拿取，放進背包"],
    [GOTO, "用左右鍵走到門前，按空白鍵進入正確房間"],
    [PLACE, "先拿起物品，走到目標房間的空位再放下"],
  ]) {
    test(`題目卡的提示維持鍵盤的說法（${question.problemType}）`, async ({ page }) => {
      await openWith(page, question);
      await expect(page.locator("#problem-hint")).toHaveText(hint);
    });
  }

  test("用滑鼠點地板也會走過去；只差一點點也照走，走到就停", async ({ page }) => {
    await openWith(page, TAKE);
    await begin(page);
    await fixStartRoom(page, { playerX: 50 });
    await clickFloor(page, 54);
    await arrivedAt(page, 54);
    expect(await playerX(page)).toBeGreaterThan(52);
    await clickFloor(page, 15);
    await arrivedAt(page, 15);
  });

  test("點了門又改點地板：改走到地板那一點，不進門", async ({ page }) => {
    await openWith(page, TAKE);
    await begin(page);
    await fixStartRoom(page, { doors: ["right"], playerX: 20 });
    const door = await centre(page, '#doors .door[data-dir="right"]');
    await page.mouse.click(door.x, door.y);
    await page.waitForFunction(() => state.walkTarget !== null && state.playerX > 25);
    await clickFloor(page, 40);
    await arrivedAt(page, 40);
    expect(await page.evaluate(() => state.col)).toBe(0);
  });

  // 門的按鈕和門的圖一樣大：圖上方的牆不算門，點那裡是走過去，不是進門。
  test("點門上方的牆：走到那個位置，不進門", async ({ page }) => {
    await openWith(page, TAKE);
    await begin(page);
    await fixStartRoom(page, { doors: ["right"], playerX: 60 });
    const box = await page.locator("#bg").boundingBox();
    await page.mouse.click(box.x + box.width * 0.92, box.y + box.height * 0.45);
    await arrivedAt(page, 90);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => ({ col: state.col, busy: state.busy }))).toEqual({ col: 0, busy: false });
  });

  test("走到一半按方向鍵：改由鍵盤控制，不再往點的地方走", async ({ page }) => {
    await openWith(page, TAKE);
    await begin(page);
    await fixStartRoom(page, { playerX: 50 });
    await clickFloor(page, 85);
    await page.waitForFunction(() => state.playerX > 55);
    await page.keyboard.press("ArrowLeft");
    expect(await page.evaluate(() => state.walkTarget)).toBeNull();
    const stopped = await playerX(page);
    await page.waitForTimeout(300);
    expect(await playerX(page)).toBeLessThanOrEqual(stopped);
  });

  test("離開確認框開著時點地板：小狗不動", async ({ page }) => {
    await openWith(page, TAKE);
    await begin(page);
    await fixStartRoom(page, { playerX: 50 });
    await page.locator("#leave-btn").click();
    await expect(leaveDialog(page)).toBeVisible();
    await page.locator("#bg").dispatchEvent("click", { clientX: 100, clientY: 600 });
    expect(await page.evaluate(() => ({ x: state.playerX, walk: state.walkTarget }))).toEqual({ x: 50, walk: null });
  });
});
