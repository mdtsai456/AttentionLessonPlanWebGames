// 只開三條規則（#184）：沒用到的變數、沒定義的名稱、跑不到的程式。
// 要關掉某一行的檢查時，在那一行寫清楚原因；不整個檔案或整個資料夾關掉。
import fs from 'node:fs';
import globals from 'globals';

const rules = {
  // ignoreRestSiblings：`const { sentAt, ...rest } = body` 這種拿掉某個欄位的寫法不算沒用到。
  'no-unused-vars': ['error', { ignoreRestSiblings: true }],
  'no-undef': 'error',
  'no-unreachable': 'error',
};

// 頁面上的 classic script 掛在 window 上、給別的檔案用的名稱（依定義的檔案分組）。
// 新增或拿掉這種全域名稱時，同時改這裡。
const pageGlobals = {
  // shared/api-base.js
  resolveApiBase: 'readonly',
  // shared/login-share.js
  WebGameLogin: 'readonly',
  // shared/require-student.js
  WebGameAuth: 'readonly',
  // shared/game-runtime.js
  WebGameRuntime: 'readonly',
  // shared/games.js
  WebGameGames: 'readonly',
  // shared/api.js
  WebGameApi: 'readonly',
  // shared/score-outbox.js
  WebGameOutbox: 'readonly',
  // shared/second-half.js
  WebGameSecondHalf: 'readonly',
  // shared/image-wait.js
  WebGameImageWait: 'readonly',
  // shared/audio.js
  WebGameAudio: 'readonly',
  // shared/assets-used.js
  WebGameAssetsUsed: 'readonly',
  // shared/game-lock.js
  WebGameLock: 'readonly',
  // shared/leave-confirm.js
  confirmLeave: 'readonly',
  cancelLeave: 'readonly',
  saveBeforeLeave: 'readonly',
  leaveTo: 'readonly',
  guardUnload: 'readonly',
  trackSave: 'readonly',
  // shared/stage-clear.js
  showStageClear: 'readonly',
  // shared/fireworks.js
  showFireworks: 'readonly',
  // shared/dat-assets.js、shared/dat-questions.js、shared/dat-save.js
  DatAssets: 'readonly',
  DatQuestions: 'readonly',
  DatSave: 'readonly',
  // DAT/assets/animals/rabbit-hit-mask.js（頂層 const，不在 window 上）
  RABBIT_HIT_MASK: 'readonly',
  // shared/tgame-support.js
  TGameSupport: 'readonly',
  // Teacher_platform/format.js、overview-stats.js、overview.js、rejected.js
  WebGameTeacherFormat: 'readonly',
  WebGameOverviewStats: 'readonly',
  WebGameOverview: 'readonly',
  WebGameRejected: 'readonly',
  // 各遊戲頁 HTML 裡的 <script>window.WEBGAME_GAME_ID = "…"</script>
  WEBGAME_GAME_ID: 'readonly',
};

// TGame/common.js 的頂層名稱：勇闖迷宮的兩個頁面（single.js、double.js）直接用（#189）。
// 從檔案讀出來，common.js 增減名稱時不用改這裡；用 let 宣告的頁面會重新指定，設成 writable。
const tgameCommon = Object.fromEntries(
  [...fs.readFileSync(new URL('./TGame/common.js', import.meta.url), 'utf8').matchAll(/^(const|let|(?:async )?function) (\w+)/gm)]
    .map(([, kind, name]) => [name, kind === 'let' ? 'writable' : 'readonly']),
);

// 各測試資料夾（Node 執行，.js 也是 ES module）。
const testDirs = ['tests', 'DCCS/tests', 'tools/tgame-tests'];

// 用 import/export 的瀏覽器檔案：頁面用 data-type="module" 載入的入口，與它們 import 的檔案。
const browserModules = [
  'DAT/double.js',
  'DAT/double-player.js',
  'DCCS/js/**/*.js',
  'EFT/single.js',
  'EFT/double.js',
  'shared/eft-*.js',
];

const browser = { ...globals.browser, ...pageGlobals };

export default [
  { ignores: ['backend/**', '**/node_modules/**'] },
  // 用不到的 eslint-disable 註解也算錯，免得留下過時的關閉。
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  {
    files: ['**/*.js'],
    ignores: [...testDirs.map((dir) => `${dir}/**`), ...browserModules],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'script', globals: browser },
    rules,
  },
  {
    files: ['TGame/single.js', 'TGame/double.js'],
    languageOptions: { globals: tgameCommon },
  },
  {
    files: browserModules,
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: browser },
    rules,
  },
  {
    files: testDirs.map((dir) => `${dir}/**/*.{js,mjs}`),
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      // page.evaluate() 的函式在頁面裡執行，會用到 window、document 與上面那些全域名稱。
      // 遊戲頁自己的頂層變數與函式（例如 state、passStage）在各測試檔開頭用 /* global */ 列出。
      globals: { ...globals.node, ...browser },
    },
    rules,
  },
];
