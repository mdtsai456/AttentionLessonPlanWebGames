// =============================================================================
// IM_single / 指令出擊（Instruction Memory）
//
// 依 Unity Instruction Memory 的規則，每關隨機產生房間地圖。玩家左右移動，
// 靠近門或物品後，按空白鍵或點擊，執行 Take（拿取）、Place（放下）或
// GoTo（進入房間）。背包固定四格。
//
// 場次流程：
//   init → startGame → prepareStage（出題卡、生成地圖）
//        → beginCurrentStage（開始倒數與移動）
//        → 過關或逾時 → finishOrAdvance
// 完成第 3 關後顯示中場休息。其餘關卡進入下一關，全部完成後呼叫 finishGame。
// 同一個課次已完成前半（後端有 stage 3）時，init 會從第 4 關開始，這一局沒有中場，也不送 stage 3。
//
// 目前由前端執行。檔案底部的 fetchQuestions／submitResult 預留題目讀取與成績送出介面。
// =============================================================================

// -----------------------------------------------------------------------------
// 常數
// -----------------------------------------------------------------------------

/** 第 3 關結束後顯示中場休息。索引從 0 開始，此時 index 即將變為 3。 */
const MIDWAY_STAGE = 3;
const TIME_LIMIT_SEC = 60;
/** 背包格數上限。 */
const BAG_SIZE = 4;
/** 左右移動速度（畫面寬度百分比 / 秒）。 */
const MOVE_SPEED = 26;
/** 玩家可與門或物品互動的水平距離，單位為畫面寬度百分比。 */
const NEAR_RANGE = 7.5;
/** 點門或物品後自動走過去，距離目標在這個範圍內（畫面寬度百分比）就算走到，執行互動。 */
const ARRIVE_RANGE = 1.2;
/** 一幀最多推進的秒數。分頁切回來或卡頓時，角色不會一口氣瞬移一大段。 */
const MAX_FRAME_SEC = 0.05;
/** 玩家移動的左右邊界，避免離開畫面。 */
const PLAYER_MIN = 10;
const PLAYER_MAX = 90;
/** 角色待機與行走動畫的每幀間隔。 */
const IDLE_FRAME_MS = 180;
const WALK_FRAME_MS = 90;
/** 進入房間時，黑色覆蓋層的淡入與淡出時長。 */
const ROOM_FADE_MS = 280;
/** GoTo 題進入正確房間後，等待玩家看清畫面再判定過關。 */
const GOTO_WAIT_MS = 1000;
/** 進入新房間、淡入剛開始時，再等這麼久才恢復操作。 */
const ROOM_ENTER_LOCK_MS = 80;
/** 一關結束（完成或時間到）後，提示顯示多久才換關。 */
const STAGE_END_MS = 700;
/** 「背包滿了」這類短提示顯示多久後自動收起。 */
const HINT_MS = 1200;
/** 後半那一局的起始關。 */
const SECOND_HALF_STAGE = 4;
/** 後端進度僅接受 0／50／100 三個值。 */
const PROGRESS_STEPS = [0, 50, 100];

// -----------------------------------------------------------------------------
// 房間與物品資料
// -----------------------------------------------------------------------------

/** Unity 房間類型 id。下方兩個表提供中文名稱與背景圖片的對應關係。 */
const ROOM_TYPES = ["Kitchen", "LivingRoom", "Bedroom", "Bathroom", "Study"];
const ROOM_LABEL = {
  Kitchen: "廚房",
  LivingRoom: "客廳",
  Bedroom: "臥室",
  Bathroom: "浴室",
  Study: "書房",
};
const ROOM_SCENE = {
  Kitchen: "img/scene/kitchen.png",
  LivingRoom: "img/scene/livingroom.png",
  Bedroom: "img/scene/bedroom.png",
  Bathroom: "img/scene/bathroom.png",
  Study: "img/scene/studyroom.png",
};

/** 物品 id 對應中文名稱。圖片路徑固定為 img/object/{id}.png。 */
const OBJECT_LABEL = {
  apple: "蘋果",
  banana: "香蕉",
  book: "書",
  boot: "靴子",
  carrot: "紅蘿蔔",
  chair: "椅子",
  fish: "魚",
  hammer: "槌子",
  hat: "帽子",
  key: "鑰匙",
  soccer: "足球",
  umbrella: "雨傘",
};
const OBJECTS = Object.keys(OBJECT_LABEL);

/**
 * 每個房間由左至右設置四個放置點。
 * x 是畫面寬度百分比。角色移動至該位置後，才能互動。
 */
const ZONE_LAYOUT = [
  { id: "ZoneC", x: 20 },
  { id: "ZoneA", x: 36 },
  { id: "ZoneB", x: 64 },
  { id: "ZoneD", x: 84 },
];

/**
 * 門在畫面上的水平位置。
 * 同一房間同時有上門與下門時，將兩者左右錯開，避免重疊。
 */
const DOOR_X = { left: 8, right: 92, up: 44, down: 56 };
const DOOR_CLOSED_SRC = "img/item/closedoor.png";
const DOOR_OPEN_SRC = "img/item/opendoor.png";
/** 所有房間連通後，再隨機多開幾次門（可能開到已有的門），讓路線不只一條。 */
const EXTRA_CONNECTIONS = 2;
/** 沒放目標物品的放置點，有這個機率放一件干擾物。 */
const DECOY_CHANCE = 0.5;

const PLAYER_IDLE = [1, 2, 3, 4].map((n) => `img/player/dog_idle_0${n}.png`);
const PLAYER_WALK = [1, 2, 3, 4, 5, 6, 7, 8].map(
  (n) => `img/player/dog_walk_0${n}.png`
);

/**
 * 未連接後端時，使用此本地題庫。
 * problemType：Take 拿取物品／Place 放至指定房間／GoTo 進入指定房間。
 * targetRoom 為 "None" 時，不限制房間。
 */
const LOCAL_QUESTIONS = [
  {
    id: "P001",
    displayText: "請拿取蘋果",
    problemType: "Take",
    targetItems: ["apple"],
    targetRoom: "None",
    timeLimit: 60,
  },
  {
    id: "P002",
    displayText: "請前往浴室",
    problemType: "GoTo",
    targetItems: [],
    targetRoom: "Bathroom",
    timeLimit: 60,
  },
  {
    id: "P003",
    displayText: "請把書放到書房",
    problemType: "Place",
    targetItems: ["book"],
    targetRoom: "Study",
    timeLimit: 60,
  },
  {
    id: "P004",
    displayText: "請拿取香蕉和帽子",
    problemType: "Take",
    targetItems: ["banana", "hat"],
    targetRoom: "None",
    timeLimit: 60,
  },
  {
    id: "P005",
    displayText: "請前往廚房",
    problemType: "GoTo",
    targetItems: [],
    targetRoom: "Kitchen",
    timeLimit: 60,
  },
  {
    id: "P006",
    displayText: "請把足球放到客廳",
    problemType: "Place",
    targetItems: ["soccer"],
    targetRoom: "LivingRoom",
    timeLimit: 60,
  },
];

// -----------------------------------------------------------------------------
// DOM
// -----------------------------------------------------------------------------

const bg = document.getElementById("bg");
const doorsEl = document.getElementById("doors");
const zonesEl = document.getElementById("zones");
const player = document.getElementById("player");
const playerImg = document.getElementById("player-img");
const scoreBox = document.getElementById("score-box");
const timerBox = document.getElementById("timer-box");
const backpackEl = document.getElementById("backpack");
const minimapEl = document.getElementById("minimap");
const roomNameEl = document.getElementById("room-name");
const feedbackEl = document.getElementById("feedback");
const fadeEl = document.getElementById("fade");
const problemPanel = document.getElementById("problem-panel");
const problemTitle = document.getElementById("problem-title");
const problemText = document.getElementById("problem-text");
const problemItems = document.getElementById("problem-items");
const problemHint = document.getElementById("problem-hint");
const startStageBtn = document.getElementById("start-stage-btn");
const midwayPanel = document.getElementById("midway-panel");
const midwayText = document.getElementById("midway-text");
const continueBtn = document.getElementById("continue-btn");
const midwayBackBtn = document.getElementById("midway-back-btn");
const resultEl = document.getElementById("result");
const resultTitle = document.getElementById("result-title");
const resultScore = document.getElementById("result-score");
const resultHint = document.getElementById("result-hint");
const replayBtn = document.getElementById("replay-btn");
const backBtn = document.getElementById("back-btn");

/** 左右鍵的按住狀態。點擊互動時，改用 walkTarget 自動移動至目標。 */
const keys = { left: false, right: false };
window.addEventListener("webgame:pause", () => { keys.left = keys.right = false; });

/** 這一局已送出（或正在送）到第幾關（3 中場 / 6 全破），與那次送出；同一關或更低的不再另送。 */
let savedStage = 0;
let savePromise = Promise.resolve();
/** 這一局的 submissionId：中場先送的第 3 關與打完的第 6 關共用，後端用較高關卡更新同一列。 */
let playId = "";
/** 這一局從第幾關開始：1 是整局，4 是同一個課次前半已完成的後半局（沒有中場，第 4、5 關離開不送）。 */
let firstStage = 1;

const state = {
  questions: [], // 目前題目的題庫，來源為後端或本地。
  index: 0, // 用於地圖尺寸。正式關卡使用 stage。
  stage: 1, // 目前關卡（1-based，共 6 關）
  task: null, // 目前關卡的題目
  taskCursor: 0,
  stageTasks: [], // 本關已結束的題目
  levelAccuracies: [],
  finishedStages: 0,
  endingStage: false,
  score: 0, // 過關數
  remaining: 60, // 本關剩餘秒數
  playing: false, // 場次是否正在進行。結算後為 false。
  stageLive: false, // 本關是否已按開始，可開始移動與倒數。
  busy: false, // 進入房間或轉場時，停用操作。
  startedAt: 0, // 場次開始時間，用於送出 durationSec。
  stageStartedAt: 0, // 本關開始時間（該關 timeUsage）
  timerId: null, // 每秒倒數的 interval
  walkTimer: null, // 角色動畫的 interval
  walkFrame: 0,
  anim: "", // "idle" | "walk"
  playerX: 50, // 玩家水平位置（%）
  facing: "right",
  walkTarget: null, // { x, action }。點擊門或物品時，先自動靠近，再執行互動。
  doors: [], // 目前房間畫出來的門 [{ dir, label, x, near }]，順序同畫面上的按鈕。
  rooms: [], // 二維陣列 rooms[row][col]
  rows: 2,
  cols: 2,
  row: 0, // 目前房間的列與欄。場次固定從 (0,0) 開始。
  col: 0,
  bag: [], // [{ id, from }]。from 表示拿取物品時所在的房間類型。
  completedItems: [], // 本關已正確完成的目標物品 id
  stageResults: [], // 各關卡的成績記錄，用於送出結果。
  lastTime: 0, // requestAnimationFrame 上一幀時間戳
  feedbackTimer: null, // 短提示自動收起的 timeout
};

init();

// -----------------------------------------------------------------------------
// 啟動與事件
// -----------------------------------------------------------------------------

/**
 * 圖片全部載完、讀取題目並綁定操作後，開始第一場遊戲。同一個課次已完成前半時從第 4 關開始。
 * 圖片沒載完不開局：否則倒數開始了，房間和要拿的物品卻還沒出現。
 */
async function init() {
  // 載入期間也要能按「離開」。
  document.getElementById("leave-btn").addEventListener("click", leaveGame);
  const imagesReady = preloadImages();
  renderBackpack();
  const startStageReady = (window.WebGameSecondHalf ? window.WebGameSecondHalf.startStage("InstructionGame", { mode: "single", slots: [1] }) : Promise.resolve(1));
  const data = await fetchQuestions();
  state.questions = data.questions;
  try {
    await imagesReady;
  } catch (error) {
    // 載入畫面已改成錯誤訊息與「重新載入」，這裡不開局。
    console.error(error);
    return;
  }
  bindEvents();
  startGame(await startStageReady);
}

/** 綁定按鈕、鍵盤、點擊門／物品，並啟動移動迴圈。 */
function bindEvents() {
  startStageBtn.addEventListener("click", beginCurrentStage);
  continueBtn.addEventListener("click", continueAfterMidway);
  midwayBackBtn.addEventListener("click", async () => {
    continueBtn.disabled = true;
    midwayBackBtn.disabled = true;
    try {
      await window.saveBeforeLeave(() => saveCurrentRun(MIDWAY_STAGE));
      window.leaveTo("../Select/index.html");
    } finally {
      // 從上一頁（bfcache）回來時兩個按鈕要能再按。
      continueBtn.disabled = false;
      midwayBackBtn.disabled = false;
    }
  });
  // 「再玩一次」會換新的一局；上一局的第 6 關成績還沒存好就先存，失敗時提示，不直接丟掉。
  replayBtn.addEventListener("click", async () => {
    replayBtn.disabled = true;
    try {
      if (state.finishedStages >= 6) {
        await window.saveBeforeLeave(() => saveCurrentRun(6), { giveUpText: "不存了，再玩一次", queuedText: "之後補送，再玩一次", rejectedText: "先不管，再玩一次" });
      }
    } finally {
      replayBtn.disabled = false;
    }
    startGame();
  });
  // 結果畫面的「返回」：第 6 關成績還在送就等它送完，上次送失敗就再送一次，
  // 否則一離開頁面請求會被取消，選單進度停在 50%。送失敗或 10 秒沒回應會提示，可再試一次。
  backBtn.addEventListener("click", async () => {
    backBtn.disabled = true;
    try {
      await window.saveBeforeLeave(() => saveCurrentRun(6));
    } finally {
      window.leaveTo("../Select/index.html");
      backBtn.disabled = false;
    }
  });
  // 還沒打完六關就關掉頁面時，先跳瀏覽器的離開詢問。
  window.guardUnload(() => state.playing);

  document.addEventListener("keydown", (event) => {
    // 遊戲暫停時（例如確定離開、成績還在送）不收操作，免得存檔期間還能撿東西、過關。
    if (inputPaused()) return;
    // 用 event.code 判斷實體按鍵：開著注音等輸入法時，按 A 的 event.key 不是 "a"（例如「ㄇ」），用 key 會收不到。
    if (event.code === "ArrowLeft" || event.code === "KeyA") {
      keys.left = true;
      state.walkTarget = null; // 手動移動時，取消自動靠近。
      event.preventDefault();
    } else if (event.code === "ArrowRight" || event.code === "KeyD") {
      keys.right = true;
      state.walkTarget = null;
      event.preventDefault();
    } else if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      // 按住不放的自動重複不算，免得同一格反覆撿起又放回。
      if (event.repeat) return;
      tryInteract();
    }
  });

  document.addEventListener("keyup", (event) => {
    if (event.code === "ArrowLeft" || event.code === "KeyA") {
      keys.left = false;
    } else if (event.code === "ArrowRight" || event.code === "KeyD") {
      keys.right = false;
    }
  });

  doorsEl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-dir]");
    const door = button && state.doors.find((item) => item.dir === button.dataset.dir);
    if (door) goToward(door.x, () => useDoor(door.dir));
  });

  zonesEl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-zone]");
    const zone = button && currentRoom().zones.find((item) => item.id === button.dataset.zone);
    if (zone) goToward(zone.x, () => useZone(zone.id));
  });

  requestAnimationFrame(tickMove);
}

// -----------------------------------------------------------------------------
// 關卡生命週期
// -----------------------------------------------------------------------------

/**
 * 開始新的一局，清除分數。每關 60 秒，只有一題。完成或逾時後進入下一關。
 * 預設從第 1 關開始；後半局從第 4 關開始，題目接著前半的順序（第 4 關出 P004）。
 */
function startGame(fromStage = 1) {
  clearInterval(state.timerId);
  state.timerId = null;
  stopWalkCycle();
  state.score = 0;
  state.playing = true;
  state.stageLive = false;
  state.busy = false;
  state.startedAt = window.WebGameRuntime.now();
  state.bag = [];
  state.completedItems = [];
  state.stageResults = [];
  state.levelAccuracies = [];
  state.finishedStages = 0;
  state.taskCursor = fromStage - 1;
  state.endingStage = false;
  firstStage = fromStage;
  savedStage = 0; // 新的一局，上一局存過哪關不算數
  savePromise = Promise.resolve();
  playId = window.WebGameApi.newSubmissionId();
  resultEl.classList.add("is-hidden");
  midwayPanel.classList.add("is-hidden");
  continueBtn.disabled = false;
  midwayBackBtn.disabled = false;
  hideFeedback();
  renderHud();
  renderBackpack();
  startStage(fromStage);
}

function startStage(stageNumber) {
  state.stage = stageNumber;
  state.index = stageNumber - 1;
  state.remaining = TIME_LIMIT_SEC;
  state.stageTasks = [];
  state.endingStage = false;
  clearInterval(state.timerId);
  state.timerId = null;
  prepareTask();
}

/** 為本關題目產生地圖並放置物品，接著顯示題目卡。玩家按開始後，才開始倒數。 */
function prepareTask() {
  const list = state.questions;
  if (!list.length) {
    finishGame("complete");
    return;
  }
  state.task = list[state.taskCursor % list.length];
  state.taskCursor += 1;

  state.stageLive = false;
  state.busy = true;
  state.completedItems = [];
  state.bag = [];
  state.playerX = 50;
  state.facing = "right";
  state.walkTarget = null;
  keys.left = false;
  keys.right = false;

  const specs = generateLevelSpecs(state.stage - 1);
  state.rows = specs.rows;
  state.cols = specs.cols;
  state.rooms = generateMap(specs.rows, specs.cols);
  assignRoomTypes(state.rooms, state.task);
  placeItems(state.rooms, state.task);
  state.row = 0;
  state.col = 0;

  renderHud();
  renderBackpack();
  renderRoom();
  showProblemPanel(state.task);
}

/** 關閉題目卡，開始本關的 60 秒倒數與移動。 */
function beginCurrentStage() {
  problemPanel.classList.add("is-hidden");
  state.stageLive = true;
  state.busy = false;
  state.stageStartedAt = window.WebGameRuntime.now();
  if (!state.timerId) {
    state.timerId = setInterval(tickTimer, 1000);
  }
}

/** 中場按「繼續挑戰」後，進入下一關。 */
function continueAfterMidway() {
  midwayPanel.classList.add("is-hidden");
  startStage(state.stage + 1);
}

function currentProblem() {
  return state.task;
}

function currentRoom() {
  return state.rooms[state.row][state.col];
}

/**
 * 地圖尺寸使用 Unity 的規則。
 * 第 1、3、5 關的 index 為偶數，尺寸為 2×3。
 * 第 2、4、6 關的 index 為奇數，尺寸為 2×2。
 */
function generateLevelSpecs(index) {
  return index % 2 === 1 ? { rows: 2, cols: 2 } : { rows: 2, cols: 3 };
}

// -----------------------------------------------------------------------------
// 地圖生成
// -----------------------------------------------------------------------------

/**
 * 產生 rows×cols 的房間網格。先使用 DFS 連接所有房間，再隨機增加門。
 * 每個房間包含四個空的 zone。placeItems 隨後放入物品。
 */
function generateMap(rows, cols) {
  const rooms = [];
  for (let r = 0; r < rows; r++) {
    rooms[r] = [];
    for (let c = 0; c < cols; c++) {
      rooms[r][c] = {
        row: r,
        col: c,
        type: null,
        hasLeft: false,
        hasRight: false,
        hasUp: false,
        hasDown: false,
        zones: ZONE_LAYOUT.map((slot) => ({ id: slot.id, x: slot.x, item: null })),
      };
    }
  }

  const visited = new Set();
  dfs(0, 0);
  addExtraConnections(EXTRA_CONNECTIONS);
  return rooms;

  /** 從 (0,0) 遍歷所有未訪問的相鄰房間，並建立連接門，避免房間孤立。 */
  function dfs(r, c) {
    visited.add(key(r, c));
    const neighbors = shuffle(getNeighbors(r, c));
    neighbors.forEach(([nr, nc, dir]) => {
      if (!visited.has(key(nr, nc))) {
        connect(rooms[r][c], rooms[nr][nc], dir);
        dfs(nr, nc);
      }
    });
  }

  /** 在已連通的地圖上隨機增加門，提供多條路線。 */
  function addExtraConnections(count) {
    for (let i = 0; i < count; i++) {
      const r = rand(rows);
      const c = rand(cols);
      const neighbors = getNeighbors(r, c);
      if (!neighbors.length) continue;
      const [nr, nc, dir] = neighbors[rand(neighbors.length)];
      connect(rooms[r][c], rooms[nr][nc], dir);
    }
  }

  function getNeighbors(r, c) {
    const list = [];
    if (c > 0) list.push([r, c - 1, "Left"]);
    if (c < cols - 1) list.push([r, c + 1, "Right"]);
    if (r > 0) list.push([r - 1, c, "Up"]);
    if (r < rows - 1) list.push([r + 1, c, "Down"]);
    return list;
  }
}

/** 在相鄰房間建立對應的門，方向為左與右，或上與下。 */
function connect(a, b, dir) {
  if (dir === "Left") {
    a.hasLeft = true;
    b.hasRight = true;
  } else if (dir === "Right") {
    a.hasRight = true;
    b.hasLeft = true;
  } else if (dir === "Up") {
    a.hasUp = true;
    b.hasDown = true;
  } else if (dir === "Down") {
    a.hasDown = true;
    b.hasUp = true;
  }
}

/**
 * 為每個網格指定房間類型。
 * GoTo 題的起點 (0,0) 不可是目標房間。其他題型隨機指定起點類型。
 * 優先將目標房間與物品的預設房間類型指定至其他網格。
 * 其餘網格優先使用未出現的類型。五種房間皆使用後，才允許重複。
 */
function assignRoomTypes(rooms, problem) {
  const cells = rooms.flat();
  const required = [];
  if (problem.targetRoom && problem.targetRoom !== "None") {
    required.push(problem.targetRoom);
  }
  problem.targetItems.forEach((item) => {
    const prefer = itemHome(item);
    if (prefer && !required.includes(prefer)) required.push(prefer);
  });

  const startForbidden =
    problem.problemType === "GoTo" ? problem.targetRoom : null;
  const startPool = ROOM_TYPES.filter((type) => type !== startForbidden);
  rooms[0][0].type = pick(startPool);

  const used = new Set([rooms[0][0].type]);
  const rest = shuffle(cells.filter((room) => !(room.row === 0 && room.col === 0)));
  required
    .filter((type) => type !== rooms[0][0].type)
    .forEach((type, index) => {
      if (!rest[index]) return;
      rest[index].type = type;
      used.add(type);
    });

  rest.forEach((room) => {
    if (room.type) return;
    const unused = ROOM_TYPES.filter((type) => !used.has(type));
    room.type = unused.length ? pick(unused) : pick(ROOM_TYPES);
    used.add(room.type);
  });
}

/**
 * 將目標物品放入指定房間的 zone。其餘格子有 50% 機率放入干擾物。
 * Take 題若指定房間，目標只出現在該房間。
 * Place 題的目標初始位置不可在指定的放置房間，避免無須移動物品即可完成。
 */
function placeItems(rooms, problem) {
  const allRooms = rooms.flat();
  let hostRooms = allRooms;
  if (problem.problemType === "Take" && problem.targetRoom !== "None") {
    hostRooms = allRooms.filter((room) => room.type === problem.targetRoom);
  } else if (problem.problemType === "Place" && problem.targetRoom !== "None") {
    hostRooms = allRooms.filter((room) => room.type !== problem.targetRoom);
  }
  if (!hostRooms.length) hostRooms = allRooms;

  const hostZones = shuffle(
    hostRooms.flatMap((room) => room.zones.map((zone) => ({ room, zone })))
  );
  problem.targetItems.forEach((item, index) => {
    if (hostZones[index]) hostZones[index].zone.item = item;
  });

  const used = new Set(problem.targetItems);
  const deco = OBJECTS.filter((item) => !used.has(item));
  allRooms.forEach((room) => {
    room.zones.forEach((zone) => {
      if (zone.item) return;
      if (Math.random() < DECOY_CHANCE && deco.length) zone.item = pick(deco);
    });
  });
}

/** 物品的預設房間類型，用於分配位置，不是必要條件。 */
function itemHome(item) {
  if (["apple", "banana", "carrot", "fish"].includes(item)) return "Kitchen";
  if (["book", "key", "hammer"].includes(item)) return "Study";
  if (["hat", "boot", "chair"].includes(item)) return "Bedroom";
  if (["soccer", "umbrella"].includes(item)) return "LivingRoom";
  return "LivingRoom";
}

// -----------------------------------------------------------------------------
// 畫面
// -----------------------------------------------------------------------------

/** 依目前房間重繪背景、門、物品與小地圖，並將角色設在 playerX。 */
function renderRoom() {
  const room = currentRoom();
  bg.style.backgroundImage = `url("${ROOM_SCENE[room.type]}")`;
  roomNameEl.textContent = ROOM_LABEL[room.type];
  player.style.left = `${state.playerX}%`;
  setPlayerFacing(state.facing);
  playAnim("idle");
  state.doors = doorsOf(room);
  renderDoors();
  renderZones(room);
  renderMinimap();
  updateNearHints();
}

/**
 * 房間的門與位置。同時有上門與下門時，將兩者左右錯開；只有一個時置於中央。
 * near 表示畫面上這扇門目前是不是開著（玩家在旁邊），剛畫好時都關著。
 */
function doorsOf(room) {
  const doors = [];
  const add = (dir, label, x) => doors.push({ dir, label, x, near: false });
  if (room.hasLeft) add("left", "左", DOOR_X.left);
  if (room.hasRight) add("right", "右", DOOR_X.right);
  if (room.hasUp && room.hasDown) {
    add("up", "上", DOOR_X.up);
    add("down", "下", DOOR_X.down);
  } else if (room.hasUp) {
    add("up", "上", 50);
  } else if (room.hasDown) {
    add("down", "下", 50);
  }
  return doors;
}

function renderDoors() {
  doorsEl.innerHTML = state.doors
    .map(
      ({ dir, label, x }) => `
        <button class="door" data-dir="${dir}" style="left:${x}%" type="button">
          <img src="${DOOR_CLOSED_SRC}" alt="${label}門" draggable="false" />
        </button>
      `
    )
    .join("");
}

/**
 * 繪製四個放置點。空位保留可點擊的 zone，供放下物品使用。
 * 物品圖片預設為透明。角色靠近後，由 CSS 的 .is-near 顯示圖片。
 */
function renderZones(room) {
  zonesEl.innerHTML = room.zones
    .map((zone) => {
      const body = zone.item
        ? `<img src="${objectSrc(zone.item)}" alt="${OBJECT_LABEL[zone.item]}" />`
        : `<div class="zone-slot" aria-hidden="true"></div>`;
      return `<button class="zone" data-zone="${zone.id}" style="left:${zone.x}%" type="button">${body}</button>`;
    })
    .join("");
}

/** 右上小地圖：目前房間標成黃色。 */
function renderMinimap() {
  minimapEl.style.gridTemplateColumns = `repeat(${state.cols}, var(--map-cell))`;
  let html = "";
  for (let r = 0; r < state.rows; r++) {
    for (let c = 0; c < state.cols; c++) {
      const here = r === state.row && c === state.col;

      // 開始：20260929，willie。
      // 有門時繪製通道。沒有門時不繪製通道。
      const room = state.rooms[r][c];
      const connections = [
        room.hasRight
          ? '<span class="map-connection is-right" aria-hidden="true"></span>'
          : "",
        room.hasDown
          ? '<span class="map-connection is-down" aria-hidden="true"></span>'
          : "",
      ].join("");
      // 結束：20260929，willie。

      html += `<span class="map-cell${here ? " is-here" : ""}" title="${ROOM_LABEL[room.type]}">${connections}</span>`;
    }
  }
  minimapEl.innerHTML = html;
}

function renderHud() {
  scoreBox.textContent = `${state.score} 分`;
  timerBox.textContent = `${Math.max(0, state.remaining)} 秒`;
}

/** 依 bag 繪製四個背包格。空格不顯示圖片。 */
function renderBackpack() {
  backpackEl.innerHTML = Array.from({ length: BAG_SIZE }, (_, index) => {
    const entry = state.bag[index];
    return `<div class="pack-slot">${
      entry ? `<img src="${objectSrc(entry.id)}" alt="${OBJECT_LABEL[entry.id]}" />` : ""
    }</div>`;
  }).join("");
}

/** 關卡開始前的題目卡：指令文字、目標物品圖、操作提示。 */
function showProblemPanel(problem) {
  problemTitle.textContent = `第 ${state.stage} 關`;
  problemText.textContent = problem.displayText;
  problemItems.innerHTML = problem.targetItems
    .map((item) => `<img src="${objectSrc(item)}" alt="${OBJECT_LABEL[item]}" />`)
    .join("");
  problemHint.textContent = controlHint(problem);
  problemPanel.classList.remove("is-hidden");
}

// -----------------------------------------------------------------------------
// 計時與移動
// -----------------------------------------------------------------------------

function tickTimer() {
  if (!state.playing || !state.stageLive) return;
  state.remaining -= 1;
  renderHud();
  if (state.remaining <= 0) timeOut();
}

/**
 * 每幀更新移動，優先處理鍵盤輸入。
 * 沒有按鍵且存在 walkTarget 時，自動移動至點擊的門或物品。
 * 距離在 ARRIVE_RANGE 以內時，執行已記錄的 action。
 */
function tickMove(now) {
  const dt = Math.min(MAX_FRAME_SEC, (now - (state.lastTime || now)) / 1000);
  state.lastTime = now;

  if (state.playing && state.stageLive && !state.busy) {
    let dir = 0;
    if (keys.left) dir -= 1;
    if (keys.right) dir += 1;
    if (!dir && state.walkTarget != null) {
      const gap = state.walkTarget.x - state.playerX;
      if (Math.abs(gap) <= ARRIVE_RANGE) {
        const action = state.walkTarget.action;
        state.walkTarget = null;
        if (action) action();
      } else {
        dir = gap > 0 ? 1 : -1;
      }
    }

    if (dir) {
      setPlayerFacing(dir < 0 ? "left" : "right");
      state.playerX = clamp(state.playerX + dir * MOVE_SPEED * dt, PLAYER_MIN, PLAYER_MAX);
      player.style.left = `${state.playerX}%`;
      playAnim("walk");
    } else {
      playAnim("idle");
    }
    updateNearHints();
  }

  requestAnimationFrame(tickMove);
}

/**
 * 點擊門或物品時，若已靠近，則立即互動。否則記錄目標，由 tickMove 自動移動。
 * 左右側門在可走範圍外（8／92），目標須夾回邊界，否則永遠走不到。
 */
function goToward(x, action) {
  if (!state.playing || !state.stageLive || state.busy || inputPaused()) return;
  if (Math.abs(state.playerX - x) <= NEAR_RANGE) {
    action();
    return;
  }
  state.walkTarget = { x: clamp(x, PLAYER_MIN, PLAYER_MAX), action };
}

function distanceTo(x) {
  return Math.abs(state.playerX - x);
}

/**
 * 依玩家與門、放置點的距離切換 .is-near。位置都從 state 讀，不讀畫面。
 * 靠近門時換成開門圖片，只在開關改變時換。靠近物品時，顯示黃框與圖片，CSS 控制透明度。
 */
function updateNearHints() {
  state.doors.forEach((door, index) => {
    const near = distanceTo(door.x) <= NEAR_RANGE;
    if (near === door.near) return;
    door.near = near;
    const button = doorsEl.children[index];
    button.classList.toggle("is-near", near);
    button.querySelector("img").src = near ? DOOR_OPEN_SRC : DOOR_CLOSED_SRC;
  });
  currentRoom().zones.forEach((zone, index) => {
    zonesEl.children[index].classList.toggle("is-near", distanceTo(zone.x) <= NEAR_RANGE);
  });
}

/** 按空白鍵或 Enter 時，優先進入互動範圍內的門。否則與最近的放置點互動。 */
function tryInteract() {
  if (!state.playing || !state.stageLive || state.busy || inputPaused()) return;
  const door = nearest(state.doors);
  const zone = nearest(currentRoom().zones);
  const doorDist = door ? distanceTo(door.x) : Infinity;
  const zoneDist = zone ? distanceTo(zone.x) : Infinity;
  if (door && doorDist <= NEAR_RANGE && doorDist <= zoneDist) {
    useDoor(door.dir);
    return;
  }
  if (zone && zoneDist <= NEAR_RANGE) useZone(zone.id);
}

/** 離玩家最近的一個（門或放置點）；一樣近時取前面的。 */
function nearest(targets) {
  let best = null;
  targets.forEach((target) => {
    if (!best || distanceTo(target.x) < distanceTo(best.x)) best = target;
  });
  return best;
}

/**
 * 進入相鄰房間時，先淡出，再更新房間與入場位置，最後淡入。
 * 使用左右門時，從相鄰房間的對側進入。
 * GoTo 題進入目標房間後，抵達當下記過關並停表，再等待 GOTO_WAIT_MS。
 */
async function useDoor(dir) {
  if (state.busy) return;
  const room = currentRoom();
  let nextRow = state.row;
  let nextCol = state.col;
  let entryX = 50;
  if (dir === "left" && room.hasLeft) {
    nextCol -= 1;
    entryX = DOOR_X.right;
  } else if (dir === "right" && room.hasRight) {
    nextCol += 1;
    entryX = DOOR_X.left;
  } else if (dir === "up" && room.hasUp) {
    nextRow -= 1;
    entryX = 50;
  } else if (dir === "down" && room.hasDown) {
    nextRow += 1;
    entryX = 50;
  } else {
    return;
  }

  state.busy = true;
  fadeEl.classList.add("is-on");
  await wait(ROOM_FADE_MS);
  state.row = nextRow;
  state.col = nextCol;
  state.playerX = clamp(entryX, PLAYER_MIN, PLAYER_MAX);
  state.walkTarget = null;
  renderRoom();
  fadeEl.classList.remove("is-on");
  handleProcess("GoTo", currentRoom().type, "None");
  const problem = currentProblem();
  const success =
    problem.problemType === "GoTo" && problem.targetRoom === currentRoom().type;
  if (success && state.stageLive) {
    // 等待那一秒倒數不能再跑，否則最後一秒抵達會被判逾時，用時也會多算。
    passStage(GOTO_WAIT_MS);
    return;
  }
  await wait(ROOM_ENTER_LOCK_MS);
  state.busy = false;
}

/**
 * 與放置點互動時，若為空位，則放下背包第一格的物品。
 * 若有物品，則放入背包。背包已滿時，只顯示提示。
 */
function useZone(zoneId) {
  if (state.busy) return;
  const zone = currentRoom().zones.find((item) => item.id === zoneId);
  if (!zone) return;

  if (!zone.item) {
    const first = state.bag[0];
    if (!first) return;
    hideFeedback(); // 背包有空位了，收起「背包滿了」
    state.bag.shift();
    zone.item = first.id;
    renderZones(currentRoom());
    renderBackpack();
    updateNearHints();
    handleProcess("Place", first.id, first.from);
    return;
  }

  if (state.bag.length >= BAG_SIZE) {
    showFeedback("背包滿了", false, HINT_MS);
    return;
  }
  const taken = zone.item;
  state.bag.push({ id: taken, from: currentRoom().type });
  zone.item = null;
  renderZones(currentRoom());
  renderBackpack();
  updateNearHints();
  handleProcess("Take", taken, "None");
}

// -----------------------------------------------------------------------------
// 過關判定（對齊 Unity Instruction Memory）
// -----------------------------------------------------------------------------

/**
 * 記錄 Take／Place 的完成狀態。GoTo 由 useDoor 判定，不在此記錄物品。
 * 題型、目標物品與目前房間皆符合時，將物品加入 completedItems。
 * targetRoom 為 None 時，不限制房間。Take 題須將物品留在背包，放下後取消完成狀態。
 * Place 題從目標房間再次拿起目標物品時，取消完成狀態。
 * Take 題放回物品且 from 符合指定房間時，取消完成狀態。指定房間為 None 時，放回即取消。
 */
function handleProcess(type, id, from) {
  const problem = currentProblem();
  if (!problem || type === "GoTo") return;

  if (type === problem.problemType) {
    if (isTargetItem(id) && roomMatches(problem.targetRoom, currentRoom().type)) {
      if (!state.completedItems.includes(id)) state.completedItems.push(id);
    }
  } else if (isTargetItem(id)) {
    if (type === "Take" && roomMatches(problem.targetRoom, currentRoom().type)) {
      state.completedItems = state.completedItems.filter((item) => item !== id);
    } else if (type === "Place" && roomMatches(problem.targetRoom, from)) {
      state.completedItems = state.completedItems.filter((item) => item !== id);
    }
  }

  if (type === problem.problemType) completedItemTask();
}

function isTargetItem(id) {
  return currentProblem().targetItems.includes(id);
}

/** targetRoom 為空或 "None" 時，所有房間皆符合條件。 */
function roomMatches(targetRoom, roomType) {
  return !targetRoom || targetRoom === "None" || targetRoom === roomType;
}

/** Take／Place 題的所有目標物品皆加入 completedItems 時，判定過關。 */
function completedItemTask() {
  const problem = currentProblem();
  const unique = [...new Set(state.completedItems)];
  if (unique.length === problem.targetItems.length && problem.targetItems.length > 0) {
    passStage();
  }
}

/** holdMs：記完成績後多停一下再換關（GoTo 抵達時用）。 */
function passStage(holdMs = 0) {
  if (!state.stageLive || state.endingStage) return;
  state.stageLive = false;
  state.busy = true;
  commitStage(true);
  state.score += 1;
  renderHud();
  showFeedback("完成！", true);
  endStage(holdMs);
}

/** 本關的 60 秒結束時，將題目記為未完成，並進入下一關或結算。 */
function timeOut() {
  if (!state.stageLive || state.endingStage) return;
  state.stageLive = false;
  commitStage(false);
  showFeedback("時間到", false);
  endStage();
}

/** 記錄本關題目的作答結果。 */
function commitStage(passed) {
  const problem = currentProblem();
  const now = window.WebGameRuntime.now();
  const record = {
    problemID: problem.id,
    type: problem.problemType,
    timeLimit: TIME_LIMIT_SEC,
    targetItemCount: problem.targetItems.length,
    passed,
    timeUsage: (now - state.stageStartedAt) / 1000,
    elapsedMs: now - state.startedAt, // 整局開始到這關結束，中途離開存檔用
  };
  state.stageResults.push(record);
  state.stageTasks.push(record);
  window.WebGameAudio?.[passed ? "playCorrect" : "playWrong"]();
}

/** 題目完成或 60 秒結束後，進入下一關。第 3 關後顯示中場休息，第 6 關後結算。 */
async function endStage(holdMs = 0) {
  if (state.endingStage) return;
  state.endingStage = true;
  state.busy = true;
  state.stageLive = false;
  clearInterval(state.timerId);
  state.timerId = null;
  const tasks = state.stageTasks;
  const rate = tasks.length ? tasks.filter((item) => item.passed).length / tasks.length : 0;
  state.levelAccuracies.push(Number(rate.toFixed(4)));
  state.finishedStages = state.stage;
  await wait(STAGE_END_MS + holdMs);
  hideFeedback();
  if (state.stage >= 6) {
    finishGame("complete");
    return;
  }
  if (state.stage === MIDWAY_STAGE) {
    // 到中場就先送第 3 關，之後直接關掉頁面也保得住前三關。
    void saveCurrentRun(MIDWAY_STAGE);
    showMidway();
    return;
  }
  await window.showStageClear(state.stage);
  startStage(state.stage + 1);
}

/** 顯示中場畫面，並送出 progress = 50 的結果，使用 Unity 的中場送出規則。 */
function showMidway() {
  state.busy = true;
  midwayText.innerHTML = "已完成一半的遊玩進度<br>要繼續遊玩嗎？";
  midwayPanel.classList.remove("is-hidden");
}

/** 所有關卡結束後結算。單關逾時不會結束整場遊戲。 */
function finishGame(reason) {
  if (!state.playing) return;
  state.playing = false;
  state.stageLive = false;
  state.busy = true;
  clearInterval(state.timerId);
  stopWalkCycle();
  problemPanel.classList.add("is-hidden");
  midwayPanel.classList.add("is-hidden");

  const answered = Math.max(state.stageResults.length, 1);
  resultTitle.textContent = "挑戰完成！";
  resultScore.textContent = `${state.score} / ${answered} 分`;
  resultHint.textContent = "六關都結束了";
  resultEl.classList.remove("is-hidden");
  window.WebGameAudio?.playComplete();

  // 第 6 關結束等待的空檔裡按過「離開」就已經存過了，saveCurrentRun 不會重送。
  void saveCurrentRun(6);
}

/**
 * 先在頁面內確認，確定後才存檔並回大廳；取消什麼都不送，遊戲照常繼續。
 * 確認框開著時遊戲時鐘暫停，第 6 關結束的等待不會在這時結算；確定後先存第 6 關，
 * 之後才跑完的結算看到 savedStage 就不再重送。
 */
async function leaveGame() {
  const leaveBtn = document.getElementById("leave-btn");
  leaveBtn.disabled = true;
  if (!(await window.confirmLeave())) {
    leaveBtn.disabled = false;
    return;
  }
  const completed = state.finishedStages;
  // 後半局沒有前半的紀錄，第 4、5 關離開什麼都不送，只有打完第 6 關才送。
  const midway = firstStage < SECOND_HALF_STAGE && completed >= MIDWAY_STAGE;
  const stage = completed >= 6 ? 6 : midway ? MIDWAY_STAGE : 0;
  // 存檔失敗或後端 10 秒沒回應會提示，可再試一次；不會默默丟掉成績。
  if (stage) await window.saveBeforeLeave(() => saveCurrentRun(stage));
  window.leaveTo("../Select/index.html");
  // 從上一頁（bfcache）回來時按鈕要能再按；已送過的檢查點不會重送。
  leaveBtn.disabled = false;
}

/**
 * 送出到第 stage 關為止的成績。每關一題，所以只取前 stage 筆紀錄：
 * 第 4–6 關中途離開存的是 stage 3，答對數、用時等都不能把第 4 關之後算進去。
 * 後半局只有第 4–6 關的紀錄，stage 6 的成績就只含這 3 關。
 */
function saveCurrentRun(stage) {
  if (stage <= savedStage) return savePromise;
  savedStage = stage;
  savePromise = sendStageResult(stage).then((ok) => {
    // 送失敗時清掉紀錄，下次離開會再送；同一個 submissionId 重送不會多一列。
    if (!ok && savedStage === stage) savedStage = 0;
    return ok;
  });
  return savePromise;
}

function sendStageResult(stage) {
  const records = state.stageResults.slice(0, stage);
  const passed = records.filter((item) => item.passed).length;
  const answered = Math.max(records.length, 1);
  // 時長一律算到第 stage 關結束當下：不含中場畫面停留、第 6 關結束後的等待，
  // 也不含之後關卡。只有還沒有紀錄時才算到現在。後半局只有 3 筆，所以取最後一筆。
  const stageRecord = records[records.length - 1];
  const endClock = stageRecord
    ? state.startedAt + stageRecord.elapsedMs
    : window.WebGameRuntime.now();
  const duration = endClock - state.startedAt;
  return submitResult({
    endTime: window.WebGameRuntime.toWallTime(endClock),
    score: passed,
    wrong: records.length - passed,
    // 0–1 的原始比例，與其他遊戲一致，不先四捨五入。
    accuracy: passed / answered,
    duration,
    stage,
    levelAccuracy: state.levelAccuracies.slice(0, stage).join(","),
    avgReactionMs: averageReaction(records),
  });
}

/** 沒有任何作答記錄時回傳 null（而不是 0），讓老師後台顯示「—」而非「0.0秒」。 */
function averageReaction(stages) {
  if (!stages.length) return null;
  const total = stages.reduce((sum, item) => sum + Number(item.timeUsage || 0), 0);
  return (total / stages.length) * 1000;
}

// -----------------------------------------------------------------------------
// 成績送出資料
// -----------------------------------------------------------------------------

/** 建立符合 Unity SendInstructionMemoryResult 格式的 payload。 */
function buildPayload(reason, progress) {
  const summary = summarize(state.stageResults);
  return {
    gameId: "InstructionGame",
    score: state.score,
    total: state.questions.length,
    durationSec: Math.round((window.WebGameRuntime.now() - state.startedAt) / 1000),
    reason,
    progress,
    stages: state.stageResults,
    imTakePlayed: summary.takePlayed,
    imTakePassed: summary.takePassed,
    imTakeFailed: summary.takeFailed,
    imPlacePlayed: summary.placePlayed,
    imPlacePassed: summary.placePassed,
    imPlaceFailed: summary.placeFailed,
    imGotoPlayed: summary.gotoPlayed,
    imGotoPassed: summary.gotoPassed,
    imGotoFailed: summary.gotoFailed,
  };
}

/** 依題型統計遊玩、成功與失敗次數。passed == null 時，只計算該題型的總數。 */
function summarize(stages) {
  const count = (type, passed) =>
    stages.filter((stage) => stage.type === type && (passed == null || stage.passed === passed)).length;
  return {
    takePlayed: count("Take"),
    takePassed: count("Take", true),
    takeFailed: count("Take", false),
    placePlayed: count("Place"),
    placePassed: count("Place", true),
    placeFailed: count("Place", false),
    gotoPlayed: count("GoTo"),
    gotoPassed: count("GoTo", true),
    gotoFailed: count("GoTo", false),
  };
}

function controlHint(problem) {
  if (problem.problemType === "GoTo") return "用左右鍵走到門前，按空白鍵進入正確房間";
  if (problem.problemType === "Place") return "先拿起物品，走到目標房間的空位再放下";
  return "靠近物品按空白鍵拿取，放進背包";
}

function objectSrc(id) {
  return `img/object/${id}.png`;
}

/** 顯示提示；給 autoHideMs 時時間到自動收起（關卡結束的提示由 endStage 收）。 */
function showFeedback(text, ok, autoHideMs = 0) {
  clearTimeout(state.feedbackTimer);
  state.feedbackTimer = autoHideMs ? setTimeout(hideFeedback, autoHideMs) : null;
  feedbackEl.textContent = text;
  feedbackEl.classList.toggle("is-correct", ok);
  feedbackEl.classList.toggle("is-wrong", !ok);
  feedbackEl.classList.add("is-show");
}

function hideFeedback() {
  clearTimeout(state.feedbackTimer);
  state.feedbackTimer = null;
  feedbackEl.classList.remove("is-show", "is-correct", "is-wrong");
  feedbackEl.textContent = "";
}

function setPlayerFacing(facing) {
  state.facing = facing;
  player.classList.toggle("is-left", facing === "left");
}

/** 切換待機與行走動畫。相同動畫正在播放時，不重置，避免每幀返回第一張圖片。 */
function playAnim(name) {
  if (state.anim === name && state.walkTimer) return;
  stopWalkCycle();
  state.anim = name;
  const frames = name === "walk" ? PLAYER_WALK : PLAYER_IDLE;
  const delay = name === "walk" ? WALK_FRAME_MS : IDLE_FRAME_MS;
  state.walkFrame = 0;
  setPlayerSprite(frames[0]);
  state.walkTimer = setInterval(() => {
    state.walkFrame = (state.walkFrame + 1) % frames.length;
    setPlayerSprite(frames[state.walkFrame]);
  }, delay);
}

function stopWalkCycle() {
  if (!state.walkTimer) return;
  clearInterval(state.walkTimer);
  state.walkTimer = null;
}

function setPlayerSprite(src) {
  if (playerImg.getAttribute("src") === src) return;
  playerImg.src = src;
}

/** 等遊戲會用到的圖全部載完（顯示載入畫面）；載入失敗時 reject，畫面上有「重新載入」。 */
function preloadImages() {
  const sources = [
    ...Object.values(ROOM_SCENE),
    ...OBJECTS.map(objectSrc),
    "img/item/closedoor.png",
    "img/item/opendoor.png",
    ...PLAYER_IDLE,
    ...PLAYER_WALK,
  ];
  if (window.WebGameImageWait) {
    // 蓋在場景上、離開鈕（z-index 12）下面，載入時仍按得到離開。
    return window.WebGameImageWait.waitFor(sources, { zIndex: 11 });
  }
  sources.forEach((src) => {
    const image = new Image();
    image.src = src;
  });
  return Promise.resolve();
}

function shuffle(list) {
  const copy = [...list];
  for (let i = 0; i < copy.length; i++) {
    const j = i + Math.floor(Math.random() * (copy.length - i));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function rand(max) {
  return Math.floor(Math.random() * max);
}

function key(r, c) {
  return `${r},${c}`;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/** 遊戲時鐘暫停中（離開確認、確定離開後存檔中、視窗太小等）：不收玩家操作。 */
function inputPaused() {
  return Boolean(window.WebGameRuntime && window.WebGameRuntime.paused);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 將得分百分比轉換為 0／50／100，供學生進度 API 使用。 */
function toProgress(score, total) {
  if (!total) return 0;
  const percent = Math.round((score / total) * 100);
  return PROGRESS_STEPS.reduce((closest, step) =>
    Math.abs(step - percent) < Math.abs(closest - percent) ? step : closest
  );
}

// -----------------------------------------------------------------------------
// 預留的後端介面。連接後端時，修改這兩個函式。
// -----------------------------------------------------------------------------

/** 讀取目前遊戲的題目。現階段回傳本地模擬資料。 */
async function fetchQuestions() {
  // -------------------------------------------------------------------------
  // 預留的題目讀取介面。連接 API 時，修改此處。
  //
  // 建議：GET /api/games/InstructionGame/questions
  //
  // 回傳範例：
  // {
  //   questions: [
  //     {
  //       id: "P001",
  //       displayText: "請拿取蘋果",
  //       problemType: "Take",          // Take | Place | GoTo
  //       targetItems: ["apple"],       // GoTo 可為 []
  //       targetRoom: "None",           // Kitchen | LivingRoom | Bedroom | Bathroom | Study | None
  //       timeLimit: 45
  //     }
  //   ]
  // }
  //
  // const response = await fetch("/api/games/InstructionGame/questions");
  // if (!response.ok) return { questions: LOCAL_QUESTIONS };
  // return await response.json();
  // -------------------------------------------------------------------------

  return { questions: LOCAL_QUESTIONS };
}

/**
 * 將本場結果送至後端。現階段只輸出日誌。
 * 中場 progress 為 50，全部完成時為 100。兩個階段各呼叫一次。
 */
async function submitResult(data) {

  const grade = sessionStorage.getItem("grade") || sessionStorage.getItem("student1_grade");
  const caseId = sessionStorage.getItem("caseId") || sessionStorage.getItem("student1_case");
  const school = sessionStorage.getItem("school") || sessionStorage.getItem("student1_school");
  // 未取得登入學生資料時，不送出成績，避免將未登入的成績寫入正式資料庫。
  if (!grade || !caseId || !school) {
    console.warn("找不到登入學生資料，成績不送出");
    return true;
  }
  const currentDay = parseInt(
    sessionStorage.getItem("currentDay")
      || sessionStorage.getItem("student1_day")
      || sessionStorage.getItem("current_day")
      || "1",
    10
  );

  const payload = {
    lessonId: "1140908_IM",
    data: {
      grade,
      caseId,
      school,
      currentDay,
      startTime: window.WebGameRuntime.toWallTime(state.startedAt),
      // 第 stage 關結束當下，endTime − startTime 才會等於 IM_duration。
      endTime: data.endTime ?? Date.now(),
      mode: "single",
      submissionId: playId,
      stats: [
        { apiname: "IM_correct", value: data.score },
        { apiname: "IM_wrong", value: data.wrong },
        { apiname: "IM_accuracy", value: data.accuracy },
        { apiname: "IM_duration", value: data.duration },
        { apiname: "IM_stage", value: data.stage },
        { apiname: "IM_levelAccuracy", value: data.levelAccuracy },
        { apiname: "IM_avgReactionMs", value: data.avgReactionMs },
      ],
    },
  };

  try {
    const res = await window.WebGameOutbox.submit(payload, { timeoutMs: window.WebGameApi.SAVE_TIMEOUT_MS });
    if (res.status !== 201) {
      const errData = await res.json().catch(() => ({}));
      console.error(`成績送出失敗 ${res.status}:`, errData.detail || "寫入失敗");
      return false;
    }
    return true;
  } catch (err) {
    console.error("成績送出失敗：", err);
    return false;
  }
}
