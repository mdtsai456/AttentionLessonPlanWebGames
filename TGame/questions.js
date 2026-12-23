// 勇闖迷宮的題目：讀 asset/主題資料.csv，抽出六關的主題，再替每一題挑左右兩邊的物品。
// CSV 欄位：主題, 主題描述, 類型, 項目1 ~ 項目N（可再加一欄「年級」）。
// 「類型」填 正確 / 錯誤；同一個主題可以分成多列。
// 項目名稱若有對應的 img/items/名稱.webp 就顯示圖片，沒有就顯示文字卡（images.js）。

export const STAGE_COUNT = 6;

const ALL_ITEMS = [
  "apple", "banana", "carrot", "fish",
  "boot", "book", "chair", "hammer",
  "hat", "key", "soccer", "umbrella",
];

// 讀不到 CSV 時的六關。
export const DEFAULT_STAGE_RULES = [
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

const pick = (items) => items[Math.floor(Math.random() * items.length)];

function shuffled(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** 六關的主題。超過 6 個時隨機選 6 個，否則照檔案順序；不足 6 個時循環補足。themes 是 null 時用預設題目。 */
export function pickStageRules(themes) {
  if (!themes) return DEFAULT_STAGE_RULES;
  const picked = themes.length > STAGE_COUNT ? shuffled(themes) : themes;
  return Array.from({ length: STAGE_COUNT }, (_, index) => picked[index % picked.length]);
}

const wrongItems = (rule) => rule.wrong ?? ALL_ITEMS.filter((item) => !rule.correct.includes(item));

/** 這一關可能出現的所有物品。 */
export const stageItems = (rule) => [...new Set([...rule.correct, ...wrongItems(rule)])];

/** 出一題：正確與錯誤物品各一個，隨機放左右。 */
export function makeQuestion(rule) {
  const correct = Math.random() < 0.5 ? "left" : "right";
  const right = pick(rule.correct);
  const wrong = pick(wrongItems(rule));
  return {
    prompt: rule.prompt,
    items: correct === "left" ? [right, wrong] : [wrong, right],
    correct,
  };
}

/** 讀題目檔。讀不到或看不懂時回 null。 */
export async function loadThemes() {
  try {
    const res = await fetch(encodeURI("asset/主題資料.csv"), { cache: "no-store" });
    if (!res.ok) return null;
    const { themes, warnings } = buildThemesFromRows(parseCSV(decodeText(await res.arrayBuffer())));
    if (warnings.length) console.warn("CSV 提醒：\n" + warnings.join("\n"));
    return themes;
  } catch (err) {
    console.warn("讀取 CSV 失敗，改用預設題目：", err);
    return null;
  }
}

// Excel 另存的 CSV 可能是 Big5。
function decodeText(buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder("big5").decode(buffer);
  }
}

const CORRECT_TYPES = ["正確", "對", "correct", "true", "o", "1"];
const WRONG_TYPES = ["錯誤", "錯", "wrong", "false", "x", "0"];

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
