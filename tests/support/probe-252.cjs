// 實驗用（#252，不合併）：每個 browser context 收 console 裡的 CSP 訊息（含完整網址）與當下跑的測試，印到 stderr。
// 用法：NODE_OPTIONS=--require=./tests/support/probe-252.cjs npx playwright test ...
const path = require('node:path');
const req = require('node:module').createRequire(path.join(process.cwd(), 'package.json'));
const pw = req('playwright-core');
let globals = null;
try { globals = require(path.join(path.dirname(req.resolve('playwright')), 'lib', 'globals.js')); } catch { /* 拿不到就不印測試名稱 */ }

function currentTest() {
  try {
    const info = globals && globals.currentTestInfo();
    return info ? `${info.titlePath.slice(1).join(' › ')} #${info.repeatEachIndex} w${info.workerIndex}` : '(不在測試中)';
  } catch { return '?'; }
}

const seen = new WeakSet();
function hookContext(ctx) {
  if (seen.has(ctx)) return;
  seen.add(ctx);
  const test = currentTest();
  ctx.on('console', (msg) => {
    const text = msg.text();
    if (!/Content Security Policy|Refused to/.test(text)) return;
    let url = '';
    try { url = msg.page() ? msg.page().url() : ''; } catch { /* page 已關 */ }
    process.stderr.write(`[probe ${new Date().toISOString()}] 測試=${test} 現在=${currentTest()} 頁面=${url} :: ${msg.type()} ${text.slice(0, 1500)} @ ${JSON.stringify(msg.location())}\n`);
  });
}

const proto = Object.getPrototypeOf(pw.chromium);
const origLaunch = proto.launch;
proto.launch = async function (...args) {
  const browser = await origLaunch.apply(this, args);
  const bproto = Object.getPrototypeOf(browser);
  if (!bproto.__probe252) {
    bproto.__probe252 = true;
    const orig = bproto.newContext;
    bproto.newContext = async function (...a) { const ctx = await orig.apply(this, a); hookContext(ctx); return ctx; };
  }
  return browser;
};
process.stderr.write(`[probe] 已掛上（globals ${globals ? '有' : '無'}）\n`);
