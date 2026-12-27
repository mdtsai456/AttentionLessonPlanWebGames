// 勇闖迷宮的題目：讀 asset/主題資料.csv（題庫），抽出六關的主題，再替每一題挑左右兩邊的物品。
// 題目只有題庫這一份；讀不到就不開局（tgame.js 的 load），不另備一套（#278）。
// CSV 是 UTF-8、逗號分隔，欄位：主題, 主題描述, 類型, 項目1 ~ 項目N；欄位裡不能有逗號或引號。
// 「類型」填 正確 或 錯誤，每個主題兩種都要有。格式不對就丟出錯誤，測試會先擋下來（tests/unit/tgame-questions.test.mjs）。
// 項目名稱若有對應的 img/items/名稱.webp 就顯示圖片，沒有就顯示文字卡（images.js）。

export const STAGE_COUNT = 6;

// 讀題庫：連不上、卡住或回應不是 2xx 時再試幾次、隔多久（和開局的圖一樣，見 shared/image-wait.js）。
const RETRIES = 2;
const RETRY_DELAY_MS = 1000;
// 連線卡住（沒有回應也沒有斷）超過這麼久就放掉，當成一次失敗。
const TIMEOUT_MS = 10_000;

const pick = (items) => items[Math.floor(Math.random() * items.length)];

function shuffled(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** 六關的主題。超過 6 個時隨機選 6 個，否則照檔案順序；不足 6 個時循環補足。 */
export function pickStageRules(themes) {
  const picked = themes.length > STAGE_COUNT ? shuffled(themes) : themes;
  return Array.from({ length: STAGE_COUNT }, (_, index) => picked[index % picked.length]);
}

/** 這一關可能出現的所有物品。 */
export const stageItems = (rule) => [...new Set([...rule.correct, ...rule.wrong])];

/** 出一題：正確與錯誤物品各一個，隨機放左右。 */
export function makeQuestion(rule) {
  const correct = Math.random() < 0.5 ? "left" : "right";
  const right = pick(rule.correct);
  const wrong = pick(rule.wrong);
  return {
    prompt: rule.prompt,
    items: correct === "left" ? [right, wrong] : [wrong, right],
    correct,
  };
}

/** 讀題庫，回主題清單。讀不到（重試後）或格式不對就丟出錯誤，呼叫端不開局。 */
export const loadThemes = async () => parseThemes(await fetchThemeFile());

/** 網路一時不穩不該讓學生卡在錯誤畫面：連不上、卡住或回應不是 2xx 時隔一下再試，試完還是不行才丟出錯誤。 */
async function fetchThemeFile() {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await fetch(encodeURI("asset/主題資料.csv"), { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`讀取題庫失敗（HTTP ${res.status}）`);
      return await res.text();
    } catch (error) {
      if (attempt === RETRIES) throw error;
      await new Promise((resolve) => { window.WebGameTimers.setTimeout(resolve, RETRY_DELAY_MS); });
    }
  }
}

/** 題庫的文字 → [{ prompt, correct, wrong }]。同一個主題的列合在一起，照第一次出現的順序。 */
export function parseThemes(text) {
  const [header, ...rows] = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/).map((line) => line.split(",").map((cell) => cell.trim()));
  if (header.slice(0, 4).join() !== "主題,主題描述,類型,項目1") throw new Error("題庫的標題列要是：主題,主題描述,類型,項目1,…");

  const themes = new Map();
  rows.forEach(([topic, description, type, ...cells], index) => {
    const items = cells.filter(Boolean);
    const list = { 正確: "correct", 錯誤: "wrong" }[type];
    if (!topic || !description || !list || !items.length) throw new Error(`題庫第 ${index + 2} 列格式不對`);
    if (!themes.has(topic)) themes.set(topic, { prompt: `請選擇符合「${description}」的方向`, correct: [], wrong: [] });
    themes.get(topic)[list].push(...items);
  });
  for (const [topic, { correct, wrong }] of themes) {
    if (!correct.length || !wrong.length) throw new Error(`題庫的「${topic}」少了正確或錯誤的項目`);
    if (correct.some((item) => wrong.includes(item))) throw new Error(`題庫的「${topic}」有項目同時列為正確與錯誤`);
  }
  return [...themes.values()];
}
