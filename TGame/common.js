// =============================================================================
// 勇闖迷宮：單人（single.js）與雙人（double.js）共用的規則、題目、CSV 讀取與物品圖片。
// 頁面先載入這個檔，再載入 single.js 或 double.js；這裡的頂層名稱兩邊直接用（#189）。
// =============================================================================
/* exported ARRIVE_MS, CSV_URL, ITEM_SWAP_MAX_WAIT_MS, MID_STAGE, NEAR_MS, PRELOAD_TIMEOUT_MS, SCENE_TURN,
   TIME_LIMIT_SEC, TURN_MS, TURN_WALK_FRAME_MS, WALK_FRAME_MS, buildStageRules, loadCsvFromUrl,
   pick, preloadLevelItems, recordStageSnapshot, setItemImage, showToast, wait -- single.js、double.js 直接用 */
/* global takeSnapshot -- single.js、double.js 各自定義：單人存一份成績，雙人存兩位玩家各一份 */

const TIME_LIMIT_SEC = 60;

const STAGE_COUNT = 6;

const MID_STAGE = 3;

const WALK_FRAME_MS = 90;

const TURN_WALK_FRAME_MS = 130;

const NEAR_MS = 1080;

const TURN_MS = 650;

const ARRIVE_MS = 320;

const PRELOAD_TIMEOUT_MS = 8000;

const ITEM_SWAP_MAX_WAIT_MS = 300;

const SCENE_TURN = {
  left: "turn-left",
  right: "turn-right",
};

const toastEl = document.getElementById("toast");

const ALL_ITEMS = [
  "apple", "banana", "carrot", "fish",
  "boot", "book", "chair", "hammer",
  "hat", "key", "soccer", "umbrella",
];

const DEFAULT_STAGE_RULES = [
  // 魚也能吃，不能當「可以吃的食物」的錯誤選項，所以這一關明列錯誤項目
  {
    prompt: "請選擇符合「可以吃的食物」的方向",
    correct: ["apple", "banana", "carrot"],
    wrong: ["boot", "book", "chair", "hammer", "hat", "key", "soccer", "umbrella"],
  },
  { prompt: "請選擇符合「可以坐的家具」的方向", correct: ["chair"] },
  { prompt: "請選擇符合「可以戴在頭上」的方向", correct: ["hat"] },
  // 雨靴也算下雨時用的，不能當錯誤選項，所以這一關明列錯誤項目
  {
    prompt: "請選擇符合「下雨時用的」的方向",
    correct: ["umbrella"],
    wrong: ["apple", "banana", "carrot", "fish", "book", "chair", "hammer", "hat", "key", "soccer"],
  },
  { prompt: "請選擇符合「水裡游的動物」的方向", correct: ["fish"] },
  { prompt: "請選擇符合「用來閱讀的」的方向", correct: ["book"] },
];

let stageRules = DEFAULT_STAGE_RULES;

let customThemes = null; // 自動載入 CSV。失敗時維持 null，並使用預設題目。

function pick(items) {
  return items[Math.floor(Math.random() * items.length)];
}

// 第 3、6 關結束當下的成績快照（快照的內容由各頁面的 takeSnapshot 決定，雙人是兩位玩家各一份）。存檔與之後的每次重送都用快照，
// 例如中場那次沒送成、第 4、5 關離開時重送第 3 關，不能把第 4、5 關的作答與時間算進去；
// 第 6 關在結算畫面停了幾分鐘才重送，時間也只算到第 6 關結束。
let stageSnapshots = {};

function recordStageSnapshot(stage) {
  stageSnapshots[stage] = takeSnapshot();
}

function itemSrc(id) {
  return `img/items/${encodeURIComponent(id)}.webp`; // 設定編碼，避免中文檔名錯誤。
}

// 保留已預載的 Image 物件，避免 GC 回收後重新下載與解碼。
const preloadedImages = new Map();

// 回傳 Promise<boolean>。圖片可用時為 true，載入失敗時為 false，不會 reject。
function preloadImage(src) {
  if (preloadedImages.has(src)) return preloadedImages.get(src).ready;
  const image = new Image();
  let ready;
  if (typeof image.decode === "function") {
    image.src = src;
    ready = image
      .decode()
      .then(() => true, () => image.complete && image.naturalWidth > 0);
  } else {
    ready = new Promise((resolve) => {
      image.onload = () => resolve(true);
      image.onerror = () => resolve(false);
      image.src = src;
    });
  }
  preloadedImages.set(src, { image, ready });
  return ready;
}

function levelItemIds(level) {
  const rule = stageRules[level - 1];
  if (!rule) return [];
  const wrongItems =
    rule.wrong || ALL_ITEMS.filter((item) => !rule.correct.includes(item));
  return Array.from(new Set([...rule.correct, ...wrongItems]));
}

// 預先下載並解碼本關所有可能使用的物品圖片。缺少的圖片記入 missingImages，之後改用文字卡。
function preloadLevelItems(level) {
  return Promise.all(
    levelItemIds(level)
      .filter((id) => !missingImages.has(id))
      .map((id) =>
        preloadImage(itemSrc(id)).then((ok) => {
          if (!ok) missingImages.add(id);
        })
      )
  );
}

const CORRECT_TYPES = ["正確", "對", "correct", "true", "o", "1"];

const WRONG_TYPES = ["錯誤", "錯", "wrong", "false", "x", "0"];

const missingImages = new Set();

function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  const counts = [",", "\t", ";"].map((d) => [d, firstLine.split(d).length - 1]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

// CSV 解析器，支援引號欄位與不同的分隔符號。
function parseCSV(text) {
  const delimiter = detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    if (row.some((cell) => cell.trim() !== "")) rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushField();
    } else if (ch === "\n") {
      pushRow();
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field !== "" || row.length) pushRow();
  return rows;
}

// 從已解析的 CSV 列建立主題。
function buildThemesFromRows(rows) {
  const warnings = [];
  if (rows.length < 2) {
    throw new Error("檔案是空的，至少需要標題列與一列題目");
  }

  const header = rows[0].map((cell) => cell.trim());
  const topicCol = header.indexOf("主題");
  const typeCol = header.indexOf("類型");
  const descCol = header.indexOf("主題描述");
  const gradeCol = header.indexOf("年級");
  if (topicCol < 0 || typeCol < 0) {
    throw new Error("找不到「主題」或「類型」欄位，請確認第一列是標題列");
  }

  let itemCols = [];
  header.forEach((name, index) => {
    if (name.startsWith("項目")) itemCols.push(index);
  });
  if (!itemCols.length) {
    const start = Math.max(topicCol, typeCol, descCol, gradeCol) + 1;
    itemCols = header.map((_, index) => index).filter((index) => index >= start);
  }
  if (!itemCols.length) throw new Error("找不到「項目1、項目2…」欄位");

  const cell = (cells, index) => (index >= 0 ? (cells[index] || "").trim() : "");
  const byKey = new Map();

  rows.slice(1).forEach((cells, index) => {
    const line = index + 2;
    const topic = cell(cells, topicCol);
    if (!topic) {
      warnings.push(`第 ${line} 列沒有主題，已略過`);
      return;
    }
    const kind = cell(cells, typeCol).toLowerCase();
    const isCorrect = CORRECT_TYPES.includes(kind);
    const isWrong = WRONG_TYPES.includes(kind);
    if (!isCorrect && !isWrong) {
      warnings.push(`第 ${line} 列的類型「${cell(cells, typeCol)}」看不懂（請填正確或錯誤），已略過`);
      return;
    }

    const grade = cell(cells, gradeCol);
    const key = `${grade}|${topic}`;
    if (!byKey.has(key)) {
      byKey.set(key, { topic, desc: "", grade, correct: [], wrong: [] });
    }
    const theme = byKey.get(key);
    const desc = cell(cells, descCol);
    if (desc && !theme.desc) theme.desc = desc;

    const target = isCorrect ? theme.correct : theme.wrong;
    itemCols
      .map((col) => cell(cells, col))
      .filter(Boolean)
      .forEach((item) => {
        if (!target.includes(item)) target.push(item);
      });
  });

  const themes = [];
  byKey.forEach((theme) => {
    theme.wrong = theme.wrong.filter((item) => !theme.correct.includes(item));
    if (!theme.correct.length) {
      warnings.push(`「${theme.topic}」沒有正確項目，已略過`);
      return;
    }
    themes.push(theme);
  });

  // 主題沒有錯誤列時，使用其他主題的正確項目作為干擾選項。
  const usable = themes.filter((theme) => {
    if (theme.wrong.length) return true;
    const borrowed = new Set();
    themes.forEach((other) => {
      if (other === theme) return;
      other.correct.forEach((item) => {
        if (!theme.correct.includes(item)) borrowed.add(item);
      });
    });
    if (!borrowed.size) {
      warnings.push(`「${theme.topic}」沒有錯誤項目可當干擾選項，已略過`);
      return false;
    }
    theme.wrong = [...borrowed];
    warnings.push(`「${theme.topic}」沒有錯誤項目，暫用其他主題的項目當干擾（建議補上錯誤列）`);
    return true;
  });

  if (!usable.length) throw new Error("沒有可用的主題");

  return {
    warnings,
    themes: usable.map((theme) => ({
      topic: theme.topic,
      grade: theme.grade,
      prompt: `請選擇符合「${theme.desc || theme.topic}」的方向`,
      correct: theme.correct,
      wrong: theme.wrong,
    })),
  };
}

// 相對於頁面（single.html、double.html）：asset/主題資料.csv
const CSV_URL = "asset/主題資料.csv";

function shuffled(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// 主題不超過 6 個時，使用檔案順序。超過 6 個時，隨機選取 6 個。不足 6 個時，循環補足。
function buildStageRules() {
  if (!customThemes || !customThemes.length) return DEFAULT_STAGE_RULES;
  const picked =
    customThemes.length > STAGE_COUNT
      ? shuffled(customThemes).slice(0, STAGE_COUNT)
      : customThemes.slice();
  for (let i = 0; picked.length < STAGE_COUNT; i += 1) {
    picked.push(customThemes[i % customThemes.length]);
  }
  return picked.map((theme) => ({
    prompt: theme.prompt,
    correct: theme.correct,
    wrong: theme.wrong,
  }));
}

let toastTimer = null;

function showToast(message, isError) {
  toastEl.textContent = message;
  toastEl.classList.toggle("is-error", Boolean(isError));
  toastEl.classList.add("is-show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("is-show"), 4500);
}

// 項目圖片：找不到 img/items/名稱.webp 時，改用文字卡（SVG）
function setItemImage(el, id) {
  el.alt = id;
  el.onerror = () => {
    el.onerror = null;
    missingImages.add(id);
    el.src = labelCard(id);
  };
  el.src = missingImages.has(id) ? labelCard(id) : itemSrc(id);
}

function xmlEscape(text) {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

function labelCard(text) {
  const chars = Array.from(text);
  const half = Math.ceil(chars.length / 2);
  const lines =
    chars.length > 3
      ? [chars.slice(0, half).join(""), chars.slice(half).join("")]
      : [text];
  const longest = Math.max(...lines.map((line) => Array.from(line).length));
  const size = Math.min(72, Math.floor(168 / longest));
  const lineHeight = size * 1.2;
  const firstY = 100 - ((lines.length - 1) * lineHeight) / 2;
  const tspans = lines
    .map(
      (line, index) =>
        `<text x="100" y="${firstY + index * lineHeight}" text-anchor="middle" dominant-baseline="central" font-size="${size}" font-weight="800" fill="#2f5d3a" font-family="'Microsoft JhengHei','Noto Sans TC','PingFang TC',sans-serif">${xmlEscape(line)}</text>`
    )
    .join("");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">` +
    `<rect x="6" y="6" width="188" height="188" rx="36" fill="#fff" stroke="#57b8e8" stroke-width="8"/>` +
    tspans +
    `</svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// =============================================================================
// CSV 匯入題目
// 欄位：主題, 主題描述, 類型, 項目1 ~ 項目N（可再加一欄「年級」）
// 「類型」填 正確 / 錯誤；同一個主題可以分成多列。
// 項目名稱若有對應的 img/items/名稱.webp 就顯示圖片，沒有就自動產生文字卡。
// =============================================================================

// 讀到並解析成功時回 true，題目放進 customThemes；失敗回 false，沿用預設題目。
async function loadCsvFromUrl(url) {
  try {
    const res = await fetch(encodeURI(url), { cache: "no-store" });
    if (!res.ok) return false;
    const buffer = await res.arrayBuffer();
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      text = new TextDecoder("big5").decode(buffer);
    }
    const { themes, warnings } = buildThemesFromRows(parseCSV(text));
    if (warnings.length) console.warn("CSV 提醒：\n" + warnings.join("\n"));
    customThemes = themes;
    return true;
  } catch (err) {
    console.warn("讀取 CSV 失敗，改用預設或先前匯入的題目：", err);
    return false;
  }
}
