import { test, expect } from '@playwright/test';

const SUBMIT_PATH = '/__test__/api/sessions';
const payload = { lessonId: 'DCCS', data: { caseId: 'T01', startTime: 1, endTime: 2 } };
// 送出時會補上 submissionId，其餘內容不變。
const sentPayload = { ...payload, data: { ...payload.data, submissionId: expect.any(String) } };

// 只載入成績模組與它用到的 shared/api.js（submissionId 用 WebGameApi.uuid），
// 使用瀏覽器原生 fetch、AbortController 與 localStorage。?runtime 時另外載入遊戲時鐘。
// WebGameTimers 同 shared/require-student.js：頁面載入時記下原生計時器。要用假時鐘的測試，
// 先 page.clock.install() 再開頁面，記下的才是假時鐘。
async function openClientPage(page, { runtime = false } = {}) {
  await page.route('**/__test__/client*', (route) => {
    const withRuntime = new URL(route.request().url()).searchParams.has('runtime');
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>DCCS client test</title>'
        + '<script>window.WebGameTimers = { setTimeout: setTimeout.bind(window), clearTimeout: clearTimeout.bind(window) };</script>'
        + (withRuntime ? '<script src="/shared/game-runtime.js"></script>' : '')
        + '<script src="/shared/api.js"></script>',
    });
  });
  await page.goto(runtime ? '/__test__/client?runtime' : '/__test__/client');
  await page.evaluate(async () => {
    // 沒有登入資料：只留 uuid，送出走一般 fetch，不走 WebGameApi.submitSession。
    window.WebGameApi = { uuid: window.WebGameApi.uuid };
    window.client = await import('/DCCS_single/js/net/client.js?v=9');
  });
}

test.beforeEach(async ({ page }) => {
  await openClientPage(page);
});

test('送出逾時會暫存；重送成功才刪除原始成績', async ({ page }) => {
  const posts = [];
  let recover = false;
  await page.route(`**${SUBMIT_PATH}`, async (route) => {
    posts.push(route.request().postDataJSON());
    if (recover) await route.fulfill({ status: 200, body: '{}' });
  });
  await page.clock.install();
  await openClientPage(page);
  const request = page.waitForRequest(`**${SUBMIT_PATH}`);
  await page.evaluate(({ payload, url }) => {
    window.result = null;
    void window.client.submitResult(payload, { url }).then((result) => { window.result = result; });
  }, { payload, url: SUBMIT_PATH });
  await request;
  await page.clock.fastForward(15_001);
  await expect.poll(() => page.evaluate(() => window.result?.ok)).toBe(false);
  expect(await page.evaluate(() => window.client.listPendingResults().map((p) => p.payload)))
    .toEqual([sentPayload]);

  recover = true;
  expect(await page.evaluate((url) => window.client.flushPendingResults({ url }), SUBMIT_PATH))
    .toEqual({ attempted: 1, sent: 1, failed: 0, rejected: 0 });
  expect(await page.evaluate(() => window.client.listPendingResults())).toEqual([]);
  expect(posts).toEqual([sentPayload, sentPayload]);
});

test('回應本文卡住也會逾時，不能把未完成的回應當作成功', async ({ page }) => {
  await page.clock.install();
  await openClientPage(page);
  await page.evaluate(({ payload, url }) => {
    // 模擬回傳 200 headers 後，持續等待回應本文的伺服器。
    window.fetch = async (_url, { signal }) => new Response(new ReadableStream({
      start(controller) {
        signal.addEventListener('abort', () => {
          controller.error(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      },
    }), { status: 200 });
    window.result = null;
    void window.client.submitResult(payload, { url }).then((result) => { window.result = result; });
  }, { payload, url: SUBMIT_PATH });
  await page.clock.fastForward(15_001);
  await expect.poll(() => page.evaluate(() => window.result?.ok)).toBe(false);
  expect(await page.evaluate(() => window.client.listPendingResults().map((p) => p.payload)))
    .toEqual([sentPayload]);
});

test('暫時失敗不增加待送筆數；永久拒絕保留原始資料供人工處理', async ({ page }) => {
  let status = 500;
  await page.route(`**${SUBMIT_PATH}`, (route) => route.fulfill({ status, body: 'unavailable' }));
  expect(await page.evaluate(({ payload, url }) => window.client.submitResult(payload, { url }),
    { payload, url: SUBMIT_PATH })).toMatchObject({ ok: false });
  expect(await page.evaluate((url) => window.client.flushPendingResults({ url }), SUBMIT_PATH))
    .toEqual({ attempted: 1, sent: 0, failed: 1, rejected: 0 });
  expect(await page.evaluate(() => window.client.listPendingResults())).toHaveLength(1);

  status = 400;
  expect(await page.evaluate((url) => window.client.flushPendingResults({ url }), SUBMIT_PATH))
    .toEqual({ attempted: 1, sent: 0, failed: 0, rejected: 1 });
  expect(await page.evaluate(() => window.client.listPendingResults())).toEqual([]);
  expect(await page.evaluate(() => window.client.listRejectedResults().map((p) => p.payload)))
    .toEqual([sentPayload]);
});

// #125 第 1 項：學生看到的是白話訊息，不是 server responded 4xx: {...}。
test('送出失敗的訊息：被後端拒絕請告訴老師，連不上說網路不穩；都不顯示原始回應', async ({ page }) => {
  await page.route(`**${SUBMIT_PATH}`, (route) => route.fulfill({ status: 422, body: '{"detail":"數值超出範圍"}' }));
  const rejected = await page.evaluate(async ({ payload, url }) => {
    const result = await window.client.submitResult(payload, { url });
    return { status: result.status, message: window.client.failureMessage(result) };
  }, { payload, url: SUBMIT_PATH });
  expect(rejected.status).toBe(422);
  expect(rejected.message).toBe('系統沒有收下這筆成績，已先留在這台電腦。請告訴老師。');

  await page.unroute(`**${SUBMIT_PATH}`);
  await page.route(`**${SUBMIT_PATH}`, (route) => route.abort());
  const offline = await page.evaluate(async ({ payload, url }) => {
    const result = await window.client.submitResult(payload, { url });
    return { status: result.status, message: window.client.failureMessage(result) };
  }, { payload, url: SUBMIT_PATH });
  expect(offline.status).toBe(null);
  expect(offline.message).toBe('成績送出失敗，可能是網路不穩。已先留在這台電腦，下次在這台電腦登入時補送。');
});

test('瀏覽器不允許本機儲存時，送出失敗仍能回傳結果', async ({ page }) => {
  await page.route(`**${SUBMIT_PATH}`, (route) => route.abort());
  await page.evaluate(() => {
    Object.defineProperty(window, 'localStorage', { get() {
      throw new DOMException('Storage unavailable', 'SecurityError');
    } });
  });
  expect(await page.evaluate(({ payload, url }) => window.client.submitResult(payload, { url }),
    { payload, url: SUBMIT_PATH })).toMatchObject({ ok: false });
  expect(await page.evaluate((url) => window.client.flushPendingResults({ url }), SUBMIT_PATH))
    .toEqual({ attempted: 0, sent: 0, failed: 0, rejected: 0 });
});

test('逾時後重送沿用同一個 submissionId，後端才能認出是同一筆', async ({ page }) => {
  const posts = [];
  let recover = false;
  await page.route(`**${SUBMIT_PATH}`, async (route) => {
    posts.push(route.request().postDataJSON());
    // 第一次：伺服器其實已寫入，但回應太慢讓前端逾時。
    if (recover) await route.fulfill({ status: 201, body: '{}' });
  });
  await page.clock.install();
  await openClientPage(page);
  const request = page.waitForRequest(`**${SUBMIT_PATH}`);
  await page.evaluate(({ payload, url }) => {
    window.result = null;
    window.inputPayload = payload;
    void window.client.submitResult(payload, { url }).then((result) => { window.result = result; });
  }, { payload, url: SUBMIT_PATH });
  await request;
  await page.clock.fastForward(15_001);
  await expect.poll(() => page.evaluate(() => window.result?.ok)).toBe(false);

  recover = true;
  expect(await page.evaluate((url) => window.client.flushPendingResults({ url }), SUBMIT_PATH))
    .toMatchObject({ sent: 1 });
  expect(posts).toHaveLength(2);
  const [first, retry] = posts.map((post) => post.data.submissionId);
  expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(retry).toBe(first);
  // 呼叫端傳進來的物件不被改動。
  expect(await page.evaluate(() => 'submissionId' in window.inputPayload.data)).toBe(false);
});

test('submissionId 由 WebGameApi.uuid 產生（全站共用的 UUID 產生器）', async ({ page }) => {
  const posts = [];
  await page.route(`**${SUBMIT_PATH}`, async (route) => {
    posts.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, body: '{}' });
  });
  await page.evaluate(() => {
    window.WebGameApi.uuid = () => '11111111-2222-4333-8444-555555555555';
  });
  expect(await page.evaluate(({ payload, url }) => window.client.submitResult(payload, { url }),
    { payload, url: SUBMIT_PATH })).toMatchObject({ ok: true });
  expect(posts.map((post) => post.data.submissionId))
    .toEqual(['11111111-2222-4333-8444-555555555555']);
});

test('遊戲暫停中（例如確定離開後）送出仍會逾時：逾時不能用會被暫停的遊戲計時器', async ({ page }) => {
  // 時鐘要在頁面記下原生計時器（WebGameTimers）前裝好，記下的才是可快轉的假時鐘。
  await page.clock.install();
  await openClientPage(page, { runtime: true });
  await page.route(`**${SUBMIT_PATH}`, () => {});
  const request = page.waitForRequest(`**${SUBMIT_PATH}`);
  await page.evaluate(({ payload, url }) => {
    window.WebGameRuntime.pause('leave-confirm');
    window.result = null;
    void window.client.submitResult(payload, { url }).then((result) => { window.result = result; });
  }, { payload, url: SUBMIT_PATH });
  await request;
  await page.clock.fastForward(15_001);
  await expect.poll(() => page.evaluate(() => window.result?.ok)).toBe(false);
  expect(await page.evaluate(() => window.WebGameRuntime.paused)).toBe(true);
  expect(await page.evaluate(() => window.client.listPendingResults().map((p) => p.payload)))
    .toEqual([sentPayload]);
});

// #145：送出前就先暫存。請求還在路上時關掉分頁（或雙人另一位的 401 讓頁面導走），成績也已經在這台電腦。
test('送出前就先暫存：請求還在路上時已在待送，成功後才刪掉；失敗時只留一筆', async ({ page }) => {
  const held = [];
  await page.route(`**${SUBMIT_PATH}`, (route) => { held.push(route); });
  const request = page.waitForRequest(`**${SUBMIT_PATH}`);
  await page.evaluate(({ payload, url }) => {
    window.result = null;
    void window.client.submitResult(payload, { url }).then((result) => { window.result = result; });
  }, { payload, url: SUBMIT_PATH });
  await request;
  expect(await page.evaluate(() => window.client.listPendingResults().map((p) => p.payload)))
    .toEqual([sentPayload]);
  await held[0].fulfill({ status: 201, body: '{}' });
  await expect.poll(() => page.evaluate(() => window.result?.ok)).toBe(true);
  expect(await page.evaluate(() => window.client.listPendingResults())).toEqual([]);

  await page.unroute(`**${SUBMIT_PATH}`);
  await page.route(`**${SUBMIT_PATH}`, (route) => route.fulfill({ status: 500, body: 'unavailable' }));
  expect(await page.evaluate(({ payload, url }) => window.client.submitResult(payload, { url }),
    { payload, url: SUBMIT_PATH })).toMatchObject({ ok: false });
  expect(await page.evaluate(() => window.client.listPendingResults().map((p) => p.payload)))
    .toEqual([sentPayload]);
});

test('送出期間留 webgame_sending_ 標記，補送不會再送那一筆；送完拿掉標記', async ({ page }) => {
  const held = [];
  await page.route(`**${SUBMIT_PATH}`, (route) => { held.push(route); });
  const request = page.waitForRequest(`**${SUBMIT_PATH}`);
  await page.evaluate(({ payload, url }) => {
    window.result = null;
    void window.client.submitResult(payload, { url }).then((result) => { window.result = result; });
  }, { payload, url: SUBMIT_PATH });
  await request;
  const markers = () => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('webgame_sending_')));
  const [marker] = await markers();
  expect(marker).toBe(`webgame_sending_${(await page.evaluate(() => window.client.listPendingResults()))[0].key}`);
  expect(await page.evaluate((url) => window.client.flushPendingResults({ url }), SUBMIT_PATH))
    .toEqual({ attempted: 0, sent: 0, failed: 0, rejected: 0 });
  expect(held).toHaveLength(1);
  await held[0].fulfill({ status: 500, body: 'unavailable' });
  await expect.poll(() => page.evaluate(() => window.result?.ok)).toBe(false);
  expect(await markers()).toEqual([]);
});

test('別的分頁的送出標記過期（超過一分鐘）就照常補送', async ({ page }) => {
  await page.route(`**${SUBMIT_PATH}`, (route) => route.fulfill({ status: 201, body: '{}' }));
  await page.evaluate((stored) => {
    localStorage.setItem('dccs_pending_1', JSON.stringify(stored));
    localStorage.setItem('webgame_sending_dccs_pending_1', String(Date.now() - 120_000));
  }, { ...payload, data: { ...payload.data, submissionId: '11111111-2222-4333-8444-555555555555' } });
  expect(await page.evaluate((url) => window.client.flushPendingResults({ url }), SUBMIT_PATH))
    .toMatchObject({ attempted: 1, sent: 1 });
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
});

test('補送期間也留 webgame_sending_ 標記：選遊戲頁不會列成待補送，別的分頁也不會同時送；送完拿掉', async ({ page }) => {
  const held = [];
  await page.route(`**${SUBMIT_PATH}`, (route) => { held.push(route); });
  await page.evaluate((stored) => {
    localStorage.setItem('dccs_pending_1', JSON.stringify(stored));
  }, { ...payload, data: { ...payload.data, submissionId: '11111111-2222-4333-8444-555555555555' } });
  const request = page.waitForRequest(`**${SUBMIT_PATH}`);
  await page.evaluate((url) => {
    window.flushed = null;
    void window.client.flushPendingResults({ url }).then((result) => { window.flushed = result; });
  }, SUBMIT_PATH);
  await request;
  expect(await page.evaluate(() => localStorage.getItem('webgame_sending_dccs_pending_1'))).not.toBeNull();
  await held[0].fulfill({ status: 500, body: 'unavailable' });
  await expect.poll(() => page.evaluate(() => window.flushed?.failed)).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('webgame_sending_dccs_pending_1'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('dccs_pending_1'))).not.toBeNull();
});

test('送出期間交給 trackSave（shared/leave-confirm.js），關分頁時繼續跳離開詢問', async ({ page }) => {
  const held = [];
  await page.route(`**${SUBMIT_PATH}`, (route) => { held.push(route); });
  const request = page.waitForRequest(`**${SUBMIT_PATH}`);
  await page.evaluate(({ payload, url }) => {
    window.tracked = [];
    window.trackSave = (promise) => {
      const entry = { settled: false };
      window.tracked.push(entry);
      promise.then(() => { entry.settled = true; }, () => { entry.settled = true; });
      return promise;
    };
    void window.client.submitResult(payload, { url });
  }, { payload, url: SUBMIT_PATH });
  await request;
  expect(await page.evaluate(() => window.tracked)).toEqual([{ settled: false }]);
  await held[0].fulfill({ status: 201, body: '{}' });
  await expect.poll(() => page.evaluate(() => window.tracked)).toEqual([{ settled: true }]);
});

// #147：開局沒拿到成績票、存檔時也拿不到，就不送（送了後端只會以「缺少成績票」拒收）。
test('拿不到成績票時不送：暫存、回傳連不上；票晚到就補進暫存，下次補送帶得到', async ({ page }) => {
  const posts = [];
  await page.route(`**${SUBMIT_PATH}`, (route) => {
    posts.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, body: '{}' });
  });
  const result = await page.evaluate(({ payload, url }) => {
    let release;
    const late = new Promise((resolve) => { release = resolve; });
    window.releaseTicket = release;
    window.lateCalls = 0;
    Object.assign(window.WebGameApi, {
      attachTicket: (body) => body,
      ensureTicket: () => Promise.resolve(null),
      lateTicket: (body) => {
        window.lateCalls += 1;
        return late.then(() => ({ ...body, ticket: 'LATE' }));
      },
    });
    return window.client.submitResult(payload, { url });
  }, { payload, url: SUBMIT_PATH });
  expect(result).toMatchObject({ ok: false, status: null });
  expect(posts).toEqual([]);
  const stored = () => page.evaluate(() => window.client.listPendingResults().map((entry) => entry.payload));
  expect(await stored()).toEqual([sentPayload]);
  expect(await page.evaluate(() => window.lateCalls)).toBe(1);

  await page.evaluate(() => window.releaseTicket());
  await expect.poll(async () => (await stored())[0]?.ticket).toBe('LATE');
  expect(posts).toEqual([]);
});

// #175：背景等票最久和送出中標記的期限一樣長（一分鐘）：每次重試前把標記重新計時，
// 等票的最後幾秒別的分頁也不會當成過期、先把沒票的那筆送出去。
test('背景等票期間，每次重試前把送出中標記重新計時；補拿結束就拿掉', async ({ page }) => {
  const { hasHook, age, key } = await page.evaluate(async ({ payload, url }) => {
    let release;
    const late = new Promise((resolve) => { release = resolve; });
    window.releaseTicket = release;
    Object.assign(window.WebGameApi, {
      attachTicket: (body) => body,
      ensureTicket: () => Promise.resolve(null),
      lateTicket: (_body, opts) => {
        window.lateOptions = opts;
        return late.then(() => null);
      },
    });
    await window.client.submitResult(payload, { url });
    const [{ key: pendingKey }] = window.client.listPendingResults();
    const markKey = `webgame_sending_${pendingKey}`;
    // 已經等了快一分鐘：別的分頁再過一下就會當成過期。
    localStorage.setItem(markKey, String(Date.now() - 59_000));
    const hook = window.lateOptions && window.lateOptions.beforeTry;
    if (typeof hook === 'function') hook();
    return { hasHook: typeof hook === 'function', age: Date.now() - Number(localStorage.getItem(markKey)), key: pendingKey };
  }, { payload, url: SUBMIT_PATH });
  expect(hasHook).toBe(true);
  expect(age).toBeLessThan(1000);
  await page.evaluate(() => window.releaseTicket());
  await expect.poll(() => page.evaluate((pendingKey) => localStorage.getItem(`webgame_sending_${pendingKey}`), key)).toBeNull();
});

// #175：拿不到票的那筆之後補送一定被退回（補送不拿票），失敗訊息不能說下次登入時補送。
test('拿不到成績票的失敗訊息不說下次登入時補送', async ({ page }) => {
  const { result, message, network } = await page.evaluate(async ({ payload, url }) => {
    Object.assign(window.WebGameApi, {
      attachTicket: (body) => body,
      ensureTicket: () => Promise.resolve(null),
      lateTicket: () => Promise.resolve(null),
    });
    const submitted = await window.client.submitResult(payload, { url });
    return {
      result: submitted,
      message: window.client.failureMessage(submitted),
      network: window.client.failureMessage({ ok: false, status: null, detail: 'Failed to fetch' }),
    };
  }, { payload, url: SUBMIT_PATH });
  expect(result).toMatchObject({ ok: false, status: null, noTicket: true });
  expect(message).not.toContain('補送');
  expect(message).toContain('請告訴老師');
  // 有票、只是連不上：照舊說下次登入時補送。
  expect(network).toContain('下次在這台電腦登入時補送');
});

// #175：用真的 shared/api.js。斷線時拿票的 fetch 立刻失敗；背景補拿票要重試到網路回來，
// 這段期間留著送出中標記（別的分頁不會先把沒票的那筆送出去）。
test('拿票立刻失敗、網路回來後：背景重拿到票補進暫存；等票期間保留送出中標記，之後補送帶得到票', async ({ page }) => {
  const student = { grade: 'G1', caseId: 'T01', school: 'A' };
  const mine = { lessonId: '1140908_DCCS', data: { ...student, mode: 'single', currentDay: 1, startTime: 1, endTime: 2, stats: [] } };
  let offline = true;
  const tickets = [];
  const posts = [];
  await page.route('**/__test__/api/sessions/ticket', (route) => {
    tickets.push(route.request().postDataJSON());
    if (offline) return route.abort();
    const { submissionId } = route.request().postDataJSON();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ticket: `T|${submissionId}` }) });
  });
  await page.route(`**${SUBMIT_PATH}`, (route) => {
    posts.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, contentType: 'application/json', body: '{"sessionId":"s"}' });
  });
  // 換回真的 shared/api.js，加上登入過的學生。
  await page.addScriptTag({ url: '/shared/api.js?real' });
  await page.evaluate((body) => {
    window.resolveApiBase = () => `${location.origin}/__test__/api`;
    window.WebGameAuth = {
      active: true,
      session: { mode: 'single', bodies: [{ role: 'student', ...body }], tokens: ['token-1'] },
      invalidate() {},
    };
  }, student);

  const result = await page.evaluate(({ payload, url }) => window.client.submitResult(payload, { url }), { payload: mine, url: SUBMIT_PATH });
  expect(result).toMatchObject({ ok: false, status: null });
  expect(posts).toEqual([]);
  const entries = () => page.evaluate(() => window.client.listPendingResults());
  const [{ key, payload: kept }] = await entries();
  expect(kept.ticket).toBeUndefined();
  const mark = () => page.evaluate((pendingKey) => localStorage.getItem(`webgame_sending_${pendingKey}`), key);
  expect(await mark()).not.toBeNull();

  offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(async () => (await entries())[0]?.payload.ticket).toBe(`T|${kept.data.submissionId}`);
  await expect.poll(mark).toBeNull();
  expect(await page.evaluate((url) => window.client.flushPendingResults({ url }), SUBMIT_PATH))
    .toMatchObject({ attempted: 1, sent: 1 });
  expect(posts.map((post) => post.ticket)).toEqual([`T|${kept.data.submissionId}`]);
  expect(await entries()).toEqual([]);
});
