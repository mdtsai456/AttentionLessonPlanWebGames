// 全部瀏覽器測試的設定：每個範圍一個 project，共用一個假後端（tests/support/server.mjs）。
//   npx playwright test --project=site    全站流程
//   npx playwright test --project=dccs    賽道攔截
//   npx playwright test --project=dat     動物追擊令
//   npx playwright test --project=tgame   勇闖迷宮
// 篩選對不到任何測試時 Playwright 回報「No tests found」並失敗。
import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// 避免預設使用 8000／8765 等常用連接埠，以免連到其他工作區的伺服器。連接埠已被佔用就失敗。
const PORT = Number(process.env.E2E_PORT || 18931);
// 賽道攔截的正式長度（每關 60 秒）：CI 不跑，見 tests/README.md。
const DCCS_FULL_LENGTH = process.env.DCCS_FULL_LENGTH === '1';

export default defineConfig({
  fullyParallel: true,
  // 每個測試都載入完整遊戲頁面，包含大型圖片與字型。主機忙碌時，啟動瀏覽器可能需要十多秒。
  workers: Number(process.env.E2E_WORKERS || 4),
  // 不重試（#141）：時好時壞的測試要查原因修測試或遊戲。
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  // 假後端在每個回應帶正式站的 CSP（backend/csp.json）；整輪結束時收到任何違規回報就失敗（#236）。
  globalTeardown: './tests/support/csp-teardown.mjs',
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    viewport: { width: 1280, height: 800 },
    // 失敗時留下 trace 與截圖，CI 會把 test-results/ 上傳成 artifact。trace 不錄 DOM 快照與畫面（每個測試都要錄，
    // 全站流程在 CI 上多花四成時間）；要完整的 trace 在本機加 --trace on 重跑。
    trace: { mode: 'retain-on-failure', snapshots: false, screenshots: false },
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'site',
      testDir: 'tests/site',
      timeout: 90_000,
    },
    {
      name: 'dccs',
      testDir: 'tests/dccs',
      testMatch: '*.spec.mjs',
      workers: 3,
      // 正式長度為每關 60 秒。完成第 3 關需 3 分鐘，整場需 6 分鐘。
      timeout: DCCS_FULL_LENGTH ? 15 * 60_000 : 6 * 60_000,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
        // 賽道攔截照舊錄完整的 trace（原本的設定）。正式長度的 trace 檔案較大，寫入時可能使測試結束流程逾時。
        trace: DCCS_FULL_LENGTH ? 'off' : 'retain-on-failure',
      },
    },
    // 動物追擊令、勇闖迷宮的每個測試自己開 browser context（畫面尺寸、攔截、假時鐘），見各自的 helpers.mjs。
    {
      name: 'dat',
      testDir: 'tests/dat',
      // 完整六關要逐題快轉假時鐘：打兩局的雙人測試在忙碌的電腦上要四、五分鐘。
      timeout: 10 * 60_000,
    },
    {
      name: 'tgame',
      testDir: 'tests/tgame',
      timeout: 3 * 60_000,
    },
  ],
  webServer: {
    // fileURLToPath：Windows 上 URL 的 pathname 是 /C:/…，node 找不到這個路徑。
    command: `node "${fileURLToPath(new URL('./tests/support/server.mjs', import.meta.url))}"`,
    url: `http://127.0.0.1:${PORT}/Home/index.html`,
    reuseExistingServer: false,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
