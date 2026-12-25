// 固定素材組與出題器（規則見 SPEC 1.7）。
// shapeCount 與 objectCount 各自獨立。所有隨機操作使用傳入的 rng。

/**
 * 建立整個關卡共用的固定素材組（SPEC 1.7）。順序使用 manifest 的順序，不要再依 id 排序：
 * build_manifest.py 已依檔名排好，一個檔名是另一個的前綴時，用 id 重排順序會相反。
 * 素材夠不夠由 build_manifest.py 檢查，不夠就不產生 manifest。
 * category 關卡的 objects 包含各類別代表圖。targetObjects 包含各類別的所有圖片。
 *
 * @param {object} manifest
 * @param {{shapeCount: number, objectCount: number, objectRule: 'model'|'category',
 *          sourceCategory?: string, sourceCategories?: Array<string>}} level
 * @returns {{shapes: Array<object>, objects: Array<object>, targetObjects: Array<object>}}
 */
export function buildLevelDeck(manifest, level) {
  const imagesOf = (id) => manifest.categories.find((category) => category.id === id).images;
  const shapes = manifest.shapes.slice(0, level.shapeCount);
  if (level.objectRule === 'model') {
    // 類別即使有更多素材，閥門仍固定使用前 objectCount 張。
    const objects = imagesOf(level.sourceCategory).slice(0, level.objectCount);
    return { shapes, objects, targetObjects: objects };
  }
  return {
    shapes,
    // 每個類別的第一張圖固定作為閥門代表。
    objects: level.sourceCategories.map((id) => imagesOf(id)[0]),
    // 目標池包含所有圖片。next() 使用洗牌袋，避免同一輪重複選取。
    targetObjects: level.sourceCategories.flatMap(imagesOf),
  };
}

/** Fisher-Yates 洗牌，使用傳入的 rng，不變更原陣列。 */
function shuffle(rng, items) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * @param {() => number} rng
 * @returns {{ next(level: object, deck: object): object }}
 */
export function createTrialGenerator(rng) {
  const pick = (items) => items[Math.floor(rng() * items.length)];
  // 每個 deck 使用獨立的洗牌袋。
  const bags = new WeakMap();

  function nextCategoryTarget(deck) {
    if (!bags.get(deck)?.length) bags.set(deck, shuffle(rng, deck.targetObjects));
    return bags.get(deck).pop();
  }

  /** 出一題：洗牌兩道閥的選項，並選取目標。category 目標在同一輪內不重複。 */
  function next(level, deck) {
    const shapeItems = shuffle(rng, deck.shapes);
    const objectItems = shuffle(rng, deck.objects);
    // 目標外框從本題形狀選項中選取，因此必定包含在 shapeItems 中。
    const frame = pick(shapeItems);
    if (level.objectRule === 'model') {
      return { target: { frame, content: pick(objectItems) }, shapeItems, objectItems };
    }
    // category 題目從該類別的所有圖片中選取。原選項只包含代表圖，換成題目圖片，目標圖案才在選項中。
    const content = nextCategoryTarget(deck);
    objectItems[objectItems.findIndex((item) => item.categoryId === content.categoryId)] = content;
    return { target: { frame, content }, shapeItems, objectItems };
  }

  return { next };
}
