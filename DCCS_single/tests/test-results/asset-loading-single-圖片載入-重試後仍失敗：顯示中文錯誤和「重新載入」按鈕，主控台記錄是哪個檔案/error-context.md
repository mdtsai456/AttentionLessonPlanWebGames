# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: asset-loading.spec.mjs >> single 圖片載入 >> 重試後仍失敗：顯示中文錯誤和「重新載入」按鈕，主控台記錄是哪個檔案
- Location: asset-loading.spec.mjs:88:5

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: locator('.dccs-overlay-error').first()
Expected: visible
Timeout: 30000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" locator('.dccs-overlay-error').first() with timeout 30000ms
  - waiting for locator('.dccs-overlay-error').first()
    - waiting for "http://localhost:18979/Home/index.html?auth=retry" navigation to finish...
    - navigated to "http://localhost:18979/Home/index.html?auth=retry"

```

```yaml
- main:
  - region "登入選單":
    - heading "AttentionLessonPlan" [level=1]
    - paragraph: 請選擇身份
    - button "學生"
    - button "老師"
    - alert: 無法連線驗證登入，請確認網路後重新嘗試登入。
```

# Test source

```ts
  1   | // 圖片載入：進度、自動重試、卡住逾時、失敗時的「重新載入」按鈕（單人與雙人）。
  2   | // 以前任何一張圖卡住，畫面就永遠停在「載入中」，沒有進度、錯誤訊息或重試按鈕。
  3   | // 圖片請求由 page.route 攔截，決定要正常回應、失敗還是永遠不回應。
  4   | 
  5   | import { test, expect } from '@playwright/test';
  6   | import { QUERY, setup } from './helpers.mjs';
  7   | 
  8   | // ready：載入完成後出現的畫面。單人是關卡提示的「繼續」，雙人是兩人共用的第 1 關提示。
  9   | // errorScreen／retry：學生看到的錯誤畫面與按鈕。雙人版由共用畫面蓋住兩位玩家各自的遮罩。
  10  | const GAMES = [
  11  |   {
  12  |     mode: 'single', path: '/DCCS_single/index.html', image: '**/DCCS_single/assets/Single.png*',
  13  |     ready: '.dccs-level-continue:not([data-break])', errorScreen: '.dccs-overlay-error', retry: '.dccs-error-retry',
  14  |   },
  15  |   {
  16  |     mode: 'double', path: '/DCCS_double/index.html', image: '**/DCCS_double/assets/Double.png*',
  17  |     ready: '#shared-level', errorScreen: '#shared-error', retry: '#shared-error-retry',
  18  |   },
  19  | ];
  20  | 
  21  | // 雙人版每位玩家各有一組遮罩，兩邊一起載入，取第一位玩家的即可。
  22  | const loading = (page) => page.locator('.dccs-overlay-loading').first();
  23  | 
  24  | /**
  25  |  * 只等 HTML 載入：瀏覽器會等所有圖片請求結束才觸發 load 事件，
  26  |  * 圖片卡住時 page.goto 預設的 waitUntil: 'load' 會跟著卡住，量不到載入中的畫面。
  27  |  */
  28  | const open = (page, url) => page.goto(url, { waitUntil: 'domcontentloaded' });
  29  | 
  30  | /** 載入完成：出現開始畫面，載入中與錯誤畫面都已消失。 */
  31  | async function expectLoaded(page, game) {
  32  |   await expect(page.locator(game.ready).first()).toBeVisible({ timeout: 30_000 });
  33  |   await expect(loading(page)).toBeHidden();
  34  |   await expect(page.locator(game.errorScreen).first()).toBeHidden();
  35  | }
  36  | 
  37  | /**
  38  |  * 攔截某張圖，記下每次請求是第幾次嘗試：遊戲重試時網址會加 ?retry=1，第一次沒有，記成 0。
  39  |  * fail(retry) 回傳 true 的那次用 how 處理（'abort' 或 'hang'），其餘正常回應。
  40  |  * 依「第幾次嘗試」決定成敗，不依請求總數：雙人版兩位玩家各載一次同一張圖，
  41  |  * 瀏覽器有時把兩個請求合成一個、有時分開送，總數不固定，以前用總數判斷的測試會時好時壞。
  42  |  */
  43  | async function interceptImage(page, pattern, { fail = () => true, how = 'abort' } = {}) {
  44  |   const state = { tries: [] };
  45  |   await page.route(pattern, async (route) => {
  46  |     const retry = Number(new URL(route.request().url()).searchParams.get('retry') ?? 0);
  47  |     state.tries.push(retry);
  48  |     if (!fail(retry)) return route.continue();
  49  |     if (how === 'hang') return; // 不回應，模擬連線停住
  50  |     return route.abort('connectionfailed');
  51  |   });
  52  |   return state;
  53  | }
  54  | 
  55  | /** 出現過哪幾次嘗試（去重、排序）：[0, 1] 代表第一次失敗後重試了一次，沒有再試第二次。 */
  56  | const triesSeen = (state) => [...new Set(state.tries)].sort();
  57  | 
  58  | for (const game of GAMES) {
  59  |   const { mode, path, image } = game;
  60  |   const errorOverlay = (page) => page.locator(game.errorScreen).first();
  61  |   const retryButton = (page) => page.locator(game.retry).first();
  62  |   test.describe(`${mode} 圖片載入`, () => {
  63  |     test('載入中顯示進度（已載入張數／總張數）', async ({ page }) => {
  64  |       await setup(page, mode);
  65  |       // 讓一張圖晚一點回應，才看得到進度停在中間。
  66  |       let release;
  67  |       const held = new Promise((resolve) => { release = resolve; });
  68  |       await page.route(image, async (route) => { await held; await route.continue(); });
  69  | 
  70  |       await open(page, `${path}${QUERY}`);
  71  | 
  72  |       await expect(loading(page)).toContainText(/正在載入圖片…（20／21）/, { timeout: 30_000 });
  73  |       release();
  74  |       await expectLoaded(page, game);
  75  |     });
  76  | 
  77  |     test('第一次載入失敗會自動重試，學生不會看到錯誤', async ({ page }) => {
  78  |       const { pageErrors } = await setup(page, mode);
  79  |       const state = await interceptImage(page, image, { fail: (retry) => retry === 0 });
  80  | 
  81  |       await open(page, `${path}${QUERY}`);
  82  | 
  83  |       await expectLoaded(page, game);
  84  |       expect(triesSeen(state)).toEqual([0, 1]);
  85  |       expect(pageErrors).toEqual([]);
  86  |     });
  87  | 
  88  |     test('重試後仍失敗：顯示中文錯誤和「重新載入」按鈕，主控台記錄是哪個檔案', async ({ page }) => {
  89  |       await setup(page, mode);
  90  |       const consoleErrors = [];
  91  |       page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  92  |       const state = await interceptImage(page, image);
  93  | 
  94  |       await open(page, `${path}${QUERY}`);
  95  | 
> 96  |       await expect(errorOverlay(page)).toBeVisible({ timeout: 30_000 });
      |                                        ^ Error: expect(locator).toBeVisible() failed
  97  |       await expect(errorOverlay(page)).toContainText('圖片載入失敗，請確認網路連線後按「重新載入」。');
  98  |       await expect(retryButton(page)).toBeVisible();
  99  |       await expect(retryButton(page)).toBeFocused();
  100 |       await expect(loading(page)).toBeHidden();
  101 |       expect(triesSeen(state)).toEqual([0, 1]);
  102 |       expect(consoleErrors.some((text) => /Double\.png|Single\.png/.test(text))).toBe(true);
  103 |     });
  104 | 
  105 |     test('按「重新載入」後網路恢復，就能正常進入遊戲', async ({ page }) => {
  106 |       await setup(page, mode);
  107 |       // 按「重新載入」之前一律失敗（第一次 + 自動重試），之後恢復。
  108 |       let online = false;
  109 |       const state = await interceptImage(page, image, { fail: () => !online });
  110 | 
  111 |       await open(page, `${path}${QUERY}`);
  112 |       await expect(retryButton(page)).toBeVisible({ timeout: 30_000 });
  113 |       const failed = state.tries.length;
  114 |       online = true;
  115 |       await retryButton(page).click();
  116 | 
  117 |       await expectLoaded(page, game);
  118 |       expect(state.tries.length).toBeGreaterThan(failed);
  119 |     });
  120 |   });
  121 | }
  122 | 
  123 | const errorOverlay = (page) => page.locator(GAMES[0].errorScreen);
  124 | const retryButton = (page) => page.locator(GAMES[0].retry);
  125 | 
  126 | test('單人：圖片一直沒有回應（連線卡住）時，逾時後顯示錯誤，不會永遠停在載入中', async ({ page }) => {
  127 |   // 預設每次等 15 秒，加上自動重試共約 30 秒。
  128 |   test.setTimeout(90_000);
  129 |   await setup(page, 'single');
  130 |   const state = await interceptImage(page, GAMES[0].image, { how: 'hang' });
  131 | 
  132 |   await open(page, `${GAMES[0].path}${QUERY}`);
  133 |   await expect(loading(page)).toBeVisible({ timeout: 30_000 });
  134 | 
  135 |   await expect(errorOverlay(page)).toBeVisible({ timeout: 45_000 });
  136 |   await expect(retryButton(page)).toBeVisible();
  137 |   expect(state.tries).toEqual([0, 1]);
  138 | });
  139 | 
  140 | test('單人：其他錯誤（不是載入失敗）不顯示「重新載入」按鈕', async ({ page }) => {
  141 |   await setup(page, 'single');
  142 |   // manifest 格式錯誤：不是網路問題，重新載入也沒用。
  143 |   await page.route('**/DCCS_single/manifest.json*', (route) => route.fulfill({
  144 |     status: 200, contentType: 'application/json', body: '{"categories": [{}]}',
  145 |   }));
  146 | 
  147 |   await open(page, `${GAMES[0].path}${QUERY}`);
  148 | 
  149 |   await expect(errorOverlay(page)).toBeVisible({ timeout: 30_000 });
  150 |   await expect(retryButton(page)).toBeHidden();
  151 | });
  152 | 
```